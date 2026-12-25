import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import uploadConfig from '../config/upload.config';
import { StorageService } from '../storage/storage.service';
import { toVideoResponse, VideoResponseDto } from './dto/video-response.dto';
import { Video } from './entities/video.entity';
import { VideoNotFoundException } from './videos.exceptions';

/** Reading videos by their unique public URL (phase-03-videos/TD-11, TD-14). */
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

  /** Non-owners get VIDEO_NOT_FOUND, never 403, so existence is not revealed (TD-14). */
  async findOwnedByPublicId(userId: string, publicId: string): Promise<Video> {
    const channel = await this.channelsService.findByUserId(userId);
    const video = channel
      ? await this.videoRepository.findOneBy({
          public_id: publicId,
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
}
