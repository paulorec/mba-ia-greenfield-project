import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { QueryFailedError, Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import uploadConfig from '../config/upload.config';
import { VideoProcessingProducer } from '../queue/video-processing.producer';
import { StorageService } from '../storage/storage.service';
import { sourceKey } from '../storage/storage-keys';
import { CompleteUploadResponseDto } from './dto/complete-upload-response.dto';
import { InitiateUploadDto } from './dto/initiate-upload.dto';
import { InitiateUploadResponseDto } from './dto/initiate-upload-response.dto';
import { Video, VideoStatus } from './entities/video.entity';
import { generatePublicId } from './public-id.util';
import {
  FileTooLargeException,
  InvalidVideoStateException,
  UnsupportedMediaTypeException,
  UploadIncompleteException,
  VideoNotFoundException,
} from './videos.exceptions';

const PG_UNIQUE_VIOLATION = '23505';
const PUBLIC_ID_MAX_ATTEMPTS = 5;
const VIDEO_MIME_TYPE = /^video\/[\w.+-]+$/i;

function isPublicIdCollision(error: unknown): boolean {
  if (!(error instanceof QueryFailedError)) return false;
  const { code, detail } = error.driverError as {
    code?: string;
    detail?: string;
  };
  return code === PG_UNIQUE_VIOLATION && !!detail?.includes('public_id');
}

/** "aula.final.mp4" → "aula.final"; names without a usable extension are kept as-is. */
export function titleFromFileName(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot > 0 ? fileName.slice(0, dot) : fileName;
}

/**
 * Direct-to-storage upload handshake (phase-03-videos/TD-03, TD-04, TD-05, TD-06):
 * the API only exchanges small JSON messages; the bytes go straight to storage.
 */
@Injectable()
export class VideoUploadsService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly channelsService: ChannelsService,
    private readonly storage: StorageService,
    private readonly processingProducer: VideoProcessingProducer,
    @Inject(uploadConfig.KEY)
    private readonly limits: ConfigType<typeof uploadConfig>,
  ) {}

  async initiate(
    userId: string,
    dto: InitiateUploadDto,
  ): Promise<InitiateUploadResponseDto> {
    if (dto.size > this.limits.maxSizeBytes) {
      throw new FileTooLargeException();
    }
    if (!VIDEO_MIME_TYPE.test(dto.contentType)) {
      throw new UnsupportedMediaTypeException();
    }

    const channel = await this.channelsService.findByUserId(userId);
    if (!channel) {
      throw new Error(`User ${userId} has no channel`);
    }

    const videoId = randomUUID();
    const key = sourceKey(videoId);
    const uploadId = await this.storage.createMultipartUpload(
      key,
      dto.contentType,
    );

    let video: Video;
    try {
      video = await this.saveDraftWithUniquePublicId({
        id: videoId,
        channel_id: channel.id,
        title: dto.title ?? titleFromFileName(dto.fileName),
        original_filename: dto.fileName,
        status: VideoStatus.DRAFT,
        mime_type: dto.contentType,
        size_bytes: dto.size,
        source_key: key,
        upload_id: uploadId,
      });
    } catch (error) {
      // Compensation: do not leave an orphan multipart upload behind.
      await this.storage.abortMultipartUpload(key, uploadId);
      throw error;
    }

    const partCount = Math.ceil(dto.size / this.limits.partSizeBytes);
    const parts = await this.storage.presignUploadParts(
      key,
      uploadId,
      partCount,
      this.limits.urlTtlSeconds,
    );

    return {
      videoId: video.id,
      publicId: video.public_id,
      status: VideoStatus.DRAFT,
      uploadId,
      partSize: this.limits.partSizeBytes,
      parts,
      expiresAt: new Date(
        Date.now() + this.limits.urlTtlSeconds * 1000,
      ).toISOString(),
    };
  }

  /**
   * Closes the multipart upload, checks the object against the declared size,
   * moves the video draft → processing and only then enqueues processing (TD-04, TD-05, TD-06).
   */
  async complete(
    userId: string,
    id: string,
  ): Promise<CompleteUploadResponseDto> {
    const video = await this.findOwnedDraft(userId, id);
    const uploadId = video.upload_id as string;

    const parts = await this.storage.listParts(video.source_key, uploadId);
    if (parts.length === 0) {
      await this.storage.abortMultipartUpload(video.source_key, uploadId);
      await this.videoRepository.delete({ id: video.id });
      throw new UploadIncompleteException();
    }

    await this.storage.completeMultipartUpload(
      video.source_key,
      uploadId,
      parts,
    );
    const size = await this.storage.headObject(video.source_key);
    if (size !== video.size_bytes) {
      await this.storage.deleteObject(video.source_key);
      await this.videoRepository.delete({ id: video.id });
      throw new UploadIncompleteException();
    }

    const result = await this.videoRepository.update(
      { id: video.id, status: VideoStatus.DRAFT },
      { status: VideoStatus.PROCESSING, upload_id: null },
    );
    if (!result.affected) {
      throw new InvalidVideoStateException();
    }

    await this.processingProducer.enqueue(video.id);

    return {
      videoId: video.id,
      publicId: video.public_id,
      status: VideoStatus.PROCESSING,
    };
  }

  /** Cancels an in-progress upload: aborts the multipart and removes the draft (TD-03). */
  async abort(userId: string, id: string): Promise<void> {
    const video = await this.findOwnedDraft(userId, id);

    await this.storage.abortMultipartUpload(
      video.source_key,
      video.upload_id as string,
    );
    await this.videoRepository.delete({
      id: video.id,
      status: VideoStatus.DRAFT,
    });
  }

  /** Non-owners get VIDEO_NOT_FOUND, never 403, so existence is not revealed (TD-14). */
  private async findOwnedDraft(userId: string, id: string): Promise<Video> {
    const channel = await this.channelsService.findByUserId(userId);
    const video = channel
      ? await this.videoRepository.findOneBy({ id, channel_id: channel.id })
      : null;
    if (!video) {
      throw new VideoNotFoundException();
    }
    if (video.status !== VideoStatus.DRAFT || !video.upload_id) {
      throw new InvalidVideoStateException();
    }
    return video;
  }

  private async saveDraftWithUniquePublicId(
    fields: Partial<Video>,
  ): Promise<Video> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.videoRepository.save(
          this.videoRepository.create({
            ...fields,
            public_id: generatePublicId(),
          }),
        );
      } catch (error) {
        if (!isPublicIdCollision(error) || attempt >= PUBLIC_ID_MAX_ATTEMPTS) {
          throw error;
        }
      }
    }
  }
}
