import { Logger } from '@nestjs/common';
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import { type Job, UnrecoverableError } from 'bullmq';
import { Repository } from 'typeorm';
import { MediaProbeService } from '../media/media-probe.service';
import type { MediaProbeResult } from '../media/media-probe.service';
import { MediaSourceUnreadableError } from '../media/media.errors';
import { MediaProcessError } from '../media/run-process';
import { ThumbnailService } from '../media/thumbnail.service';
import {
  type ProcessVideoJobData,
  VIDEO_PROCESSING_QUEUE,
} from '../queue/queue.constants';
import { StorageService } from '../storage/storage.service';
import { thumbnailKey } from '../storage/storage-keys';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import {
  isUnrecoverableReason,
  ProcessingFailureReason,
} from './processing-failure-reason';

/** Long enough for ffprobe + ffmpeg range reads of a large source. */
const SOURCE_URL_TTL_SECONDS = 3600;

/**
 * Consumes `process-video` (plan → Events/Messages): metadata via ffprobe,
 * thumbnail via ffmpeg, then `processing → ready`. Every write is guarded by
 * `status = 'processing'`, so re-deliveries are no-ops (TD-05, TD-08, TD-12).
 */
@Processor(VIDEO_PROCESSING_QUEUE)
export class VideoProcessingConsumer extends WorkerHost {
  private readonly logger = new Logger(VideoProcessingConsumer.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storage: StorageService,
    private readonly probeService: MediaProbeService,
    private readonly thumbnailService: ThumbnailService,
  ) {
    super();
  }

  async process(job: Job<ProcessVideoJobData>): Promise<void> {
    const { videoId } = job.data;
    const video = await this.videoRepository.findOneBy({ id: videoId });
    if (!video || video.status !== VideoStatus.PROCESSING) {
      this.logger.log(`Skipping ${videoId}: not in processing`);
      return;
    }

    const sourceUrl = await this.storage.presignGetObject(video.source_key, {
      client: 'internal',
      ttlSeconds: SOURCE_URL_TTL_SECONDS,
    });

    const probe = await this.probe(sourceUrl);
    const jpeg = await this.extractThumbnail(sourceUrl, probe.durationSeconds);

    const key = thumbnailKey(videoId);
    await this.storage.putObject(key, jpeg, 'image/jpeg');

    await this.videoRepository.update(
      { id: videoId, status: VideoStatus.PROCESSING },
      {
        status: VideoStatus.READY,
        duration_seconds: probe.durationSeconds,
        width: probe.width,
        height: probe.height,
        video_codec: probe.videoCodec,
        audio_codec: probe.audioCodec,
        metadata: probe.metadata,
        thumbnail_key: key,
        processed_at: new Date(),
      },
    );
  }

  /** Marks the video `failed` once the job will not be retried any more (TD-12). */
  @OnWorkerEvent('failed')
  async onFailed(
    job: Job<ProcessVideoJobData> | undefined,
    error: Error,
  ): Promise<void> {
    if (!job) return;

    const unrecoverable = error instanceof UnrecoverableError;
    const attempts = job.opts.attempts ?? 1;
    if (!unrecoverable && job.attemptsMade < attempts) return;

    const reason =
      unrecoverable && isUnrecoverableReason(error.message)
        ? error.message
        : ProcessingFailureReason.PROCESSING_FAILED;

    this.logger.warn(
      `Video ${job.data.videoId} failed (${reason}): ${error.message}`,
    );
    await this.videoRepository.update(
      { id: job.data.videoId, status: VideoStatus.PROCESSING },
      {
        status: VideoStatus.FAILED,
        failure_reason: reason,
        processed_at: new Date(),
      },
    );
  }

  private async probe(url: string): Promise<MediaProbeResult> {
    try {
      return await this.probeService.probe(url);
    } catch (error) {
      if (error instanceof MediaSourceUnreadableError) {
        throw new UnrecoverableError(ProcessingFailureReason.SOURCE_UNREADABLE);
      }
      throw error;
    }
  }

  private async extractThumbnail(
    url: string,
    durationSeconds: number | null,
  ): Promise<Buffer> {
    try {
      return await this.thumbnailService.extractFrame(url, durationSeconds);
    } catch (error) {
      // A timeout may be transient (slow storage) — let it retry.
      if (error instanceof MediaProcessError && !error.timedOut) {
        throw new UnrecoverableError(ProcessingFailureReason.THUMBNAIL_FAILED);
      }
      throw error;
    }
  }
}
