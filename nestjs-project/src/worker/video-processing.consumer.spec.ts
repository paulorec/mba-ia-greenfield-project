import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { type Job, UnrecoverableError } from 'bullmq';
import { MediaProbeService } from '../media/media-probe.service';
import { MediaSourceUnreadableError } from '../media/media.errors';
import { MediaProcessError } from '../media/run-process';
import { ThumbnailService } from '../media/thumbnail.service';
import type { ProcessVideoJobData } from '../queue/queue.constants';
import { StorageService } from '../storage/storage.service';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import { VideoProcessingConsumer } from './video-processing.consumer';

const VIDEO_ID = '7b0c3f1e-2d4a-4c5b-9e8f-1a2b3c4d5e6f';

const job = (overrides: Partial<Job> = {}) =>
  ({
    data: { videoId: VIDEO_ID },
    attemptsMade: 1,
    opts: { attempts: 3 },
    ...overrides,
  }) as unknown as Job<ProcessVideoJobData>;

describe('VideoProcessingConsumer', () => {
  let consumer: VideoProcessingConsumer;
  const repository = { findOneBy: jest.fn(), update: jest.fn() };
  const storage = { presignGetObject: jest.fn(), putObject: jest.fn() };
  const probeService = { probe: jest.fn() };
  const thumbnailService = { extractFrame: jest.fn() };
  const probeResult = {
    durationSeconds: 3,
    width: 640,
    height: 360,
    videoCodec: 'h264',
    audioCodec: 'aac',
    sizeBytes: 1000,
    metadata: { format: {}, streams: [] },
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    repository.findOneBy.mockResolvedValue({
      id: VIDEO_ID,
      status: VideoStatus.PROCESSING,
      source_key: `videos/${VIDEO_ID}/source`,
    });
    repository.update.mockResolvedValue({ affected: 1 });
    storage.presignGetObject.mockResolvedValue('http://minio:9000/signed');
    probeService.probe.mockResolvedValue(probeResult);
    thumbnailService.extractFrame.mockResolvedValue(Buffer.from([0xff, 0xd8]));

    const moduleRef = await Test.createTestingModule({
      providers: [
        VideoProcessingConsumer,
        { provide: getRepositoryToken(Video), useValue: repository },
        { provide: StorageService, useValue: storage },
        { provide: MediaProbeService, useValue: probeService },
        { provide: ThumbnailService, useValue: thumbnailService },
      ],
    }).compile();
    consumer = moduleRef.get(VideoProcessingConsumer);
  });

  describe('process', () => {
    it.each([
      ['ready', { id: VIDEO_ID, status: VideoStatus.READY }],
      ['draft', { id: VIDEO_ID, status: VideoStatus.DRAFT }],
      ['missing', null],
    ])(
      'should not touch a %s video (idempotent re-delivery)',
      async (_, video) => {
        repository.findOneBy.mockResolvedValue(video);

        await consumer.process(job());

        expect(probeService.probe).not.toHaveBeenCalled();
        expect(storage.putObject).not.toHaveBeenCalled();
        expect(repository.update).not.toHaveBeenCalled();
      },
    );

    it('should read the source through an internal presigned URL', async () => {
      await consumer.process(job());

      expect(storage.presignGetObject).toHaveBeenCalledWith(
        `videos/${VIDEO_ID}/source`,
        expect.objectContaining({ client: 'internal' }),
      );
      expect(probeService.probe).toHaveBeenCalledWith(
        'http://minio:9000/signed',
      );
      expect(thumbnailService.extractFrame).toHaveBeenCalledWith(
        'http://minio:9000/signed',
        3,
      );
    });

    it('should store the thumbnail and move processing → ready with the metadata', async () => {
      await consumer.process(job());

      expect(storage.putObject).toHaveBeenCalledWith(
        `videos/${VIDEO_ID}/thumbnail.jpg`,
        Buffer.from([0xff, 0xd8]),
        'image/jpeg',
      );
      expect(repository.update).toHaveBeenCalledWith(
        { id: VIDEO_ID, status: VideoStatus.PROCESSING },
        expect.objectContaining({
          status: VideoStatus.READY,
          duration_seconds: 3,
          width: 640,
          height: 360,
          video_codec: 'h264',
          audio_codec: 'aac',
          metadata: probeResult.metadata,
          thumbnail_key: `videos/${VIDEO_ID}/thumbnail.jpg`,
          processed_at: expect.any(Date),
        }),
      );
    });

    it('should turn an unreadable source into UnrecoverableError(SOURCE_UNREADABLE)', async () => {
      probeService.probe.mockRejectedValue(
        new MediaSourceUnreadableError('no video stream'),
      );

      const error = await consumer.process(job()).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(UnrecoverableError);
      expect((error as Error).message).toBe('SOURCE_UNREADABLE');
      expect(repository.update).not.toHaveBeenCalled();
    });

    it('should turn an ffmpeg failure into UnrecoverableError(THUMBNAIL_FAILED)', async () => {
      thumbnailService.extractFrame.mockRejectedValue(
        new MediaProcessError('ffmpeg', 1, 'decode error'),
      );

      const error = await consumer.process(job()).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(UnrecoverableError);
      expect((error as Error).message).toBe('THUMBNAIL_FAILED');
    });

    it('should let an ffmpeg timeout propagate as retryable', async () => {
      const timeout = new MediaProcessError('ffmpeg', null, '', true);
      thumbnailService.extractFrame.mockRejectedValue(timeout);

      await expect(consumer.process(job())).rejects.toBe(timeout);
    });

    it('should let other errors (e.g. storage down) propagate as retryable', async () => {
      const storageDown = new Error('connect ECONNREFUSED minio:9000');
      storage.presignGetObject.mockRejectedValue(storageDown);

      await expect(consumer.process(job())).rejects.toBe(storageDown);
    });
  });

  describe('onFailed', () => {
    it('should mark failed with the unrecoverable reason on the first attempt', async () => {
      await consumer.onFailed(
        job({ attemptsMade: 1 }),
        new UnrecoverableError('SOURCE_UNREADABLE'),
      );

      expect(repository.update).toHaveBeenCalledWith(
        { id: VIDEO_ID, status: VideoStatus.PROCESSING },
        {
          status: VideoStatus.FAILED,
          failure_reason: 'SOURCE_UNREADABLE',
          processed_at: expect.any(Date),
        },
      );
    });

    it('should not mark failed while retries remain', async () => {
      await consumer.onFailed(job({ attemptsMade: 2 }), new Error('timeout'));

      expect(repository.update).not.toHaveBeenCalled();
    });

    it('should mark failed with PROCESSING_FAILED once attempts are exhausted', async () => {
      await consumer.onFailed(job({ attemptsMade: 3 }), new Error('timeout'));

      expect(repository.update).toHaveBeenCalledWith(
        { id: VIDEO_ID, status: VideoStatus.PROCESSING },
        expect.objectContaining({
          status: VideoStatus.FAILED,
          failure_reason: 'PROCESSING_FAILED',
        }),
      );
    });

    it('should use PROCESSING_FAILED for an UnrecoverableError with an unknown message', async () => {
      await consumer.onFailed(job(), new UnrecoverableError('something else'));

      expect(repository.update).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ failure_reason: 'PROCESSING_FAILED' }),
      );
    });

    it('should ignore a failed event without a job', async () => {
      await consumer.onFailed(undefined, new Error('stalled'));

      expect(repository.update).not.toHaveBeenCalled();
    });
  });
});
