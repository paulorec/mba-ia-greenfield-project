import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { FindOptionsWhere, Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import uploadConfig from '../config/upload.config';
import { StorageService } from '../storage/storage.service';
import { toVideoResponse, VideoResponseDto } from './dto/video-response.dto';
import { Video, VideoStatus } from './entities/video.entity';
import {
  VideoNotFoundException,
  VideoNotReadyException,
} from './videos.exceptions';

export type PlaybackMode = 'stream' | 'download';

/**
 * RFC 6266 `attachment` value: a quoted ASCII `filename` (non-ASCII replaced by `_`)
 * plus `filename*=UTF-8''…` when the original name is not plain ASCII.
 */
export function attachmentDisposition(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  if (ascii === fileName) {
    return `attachment; filename="${ascii}"`;
  }
  const encoded = encodeURIComponent(fileName).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** Owner-scoped video lookups and reading/playback by the unique public URL (TD-11, TD-14). */
@Injectable()
export class VideosService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly channelsService: ChannelsService,
    private readonly storage: StorageService,
    @Inject(uploadConfig.KEY)
    private readonly limits: ConfigType<typeof uploadConfig>,
  ) {}

  async findOwnedById(userId: string, id: string): Promise<Video> {
    return this.findOwned(userId, { id });
  }

  async findOwnedByPublicId(userId: string, publicId: string): Promise<Video> {
    return this.findOwned(userId, { public_id: publicId });
  }

  /** Non-owners get VIDEO_NOT_FOUND, never 403, so existence is not revealed (TD-14). */
  private async findOwned(
    userId: string,
    where: FindOptionsWhere<Video>,
  ): Promise<Video> {
    const channel = await this.channelsService.findByUserId(userId);
    const video = channel
      ? await this.videoRepository.findOneBy({
          ...where,
          channel_id: channel.id,
        })
      : null;
    if (!video) {
      throw new VideoNotFoundException();
    }
    return video;
  }

  async toResponse(video: Video): Promise<VideoResponseDto> {
    return toVideoResponse(video, (key) =>
      this.storage.presignGetObject(key, {
        client: 'public',
        ttlSeconds: this.limits.playbackUrlTtlSeconds,
      }),
    );
  }

  /**
   * Short-lived presigned URL on the public endpoint: the storage serves the bytes
   * (and `Range` → 206) directly, nothing passes through the API (TD-13, TD-14).
   */
  async getPlaybackUrl(
    userId: string,
    publicId: string,
    mode: PlaybackMode,
  ): Promise<string> {
    const video = await this.findOwnedByPublicId(userId, publicId);
    if (video.status !== VideoStatus.READY) {
      throw new VideoNotReadyException();
    }
    return this.storage.presignGetObject(video.source_key, {
      client: 'public',
      ttlSeconds: this.limits.playbackUrlTtlSeconds,
      contentType: video.mime_type,
      contentDisposition:
        mode === 'download'
          ? attachmentDisposition(video.original_filename)
          : undefined,
    });
  }
}
