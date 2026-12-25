import { Test, TestingModule } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { getQueueToken } from '@nestjs/bullmq';
import { TypeOrmModule } from '@nestjs/typeorm';
import { HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { randomUUID } from 'node:crypto';
import { Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import { MediaModule } from '../media/media.module';
import {
  PROCESS_VIDEO_JOB,
  VIDEO_PROCESSING_QUEUE,
} from '../queue/queue.constants';
import { QueueModule } from '../queue/queue.module';
import { VideoProcessingProducer } from '../queue/video-processing.producer';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import { sourceKey, thumbnailKey } from '../storage/storage-keys';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { obliterateQueue, useTestQueuePrefix } from '../test/queue';
import {
  TEST_BUCKET,
  createTestS3Client,
  emptyBucket,
  useTestBucket,
} from '../test/storage';
import { createVideoFixture } from '../test/video-fixture';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import { VideoProcessingConsumer } from './video-processing.consumer';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideoProcessingConsumer (integration — DB + MinIO + Redis + ffmpeg, in-process worker)', () => {
  let moduleRef: TestingModule;
  let dataSource: DataSource;
  let queue: Queue;
  let producer: VideoProcessingProducer;
  let storage: StorageService;
  let s3: S3Client;
  let fixture: Buffer;
  let channel: Channel;
  let counter = 0;

  beforeAll(async () => {
    useTestBucket();
    useTestQueuePrefix();
    s3 = createTestS3Client();
    fixture = await createVideoFixture();

    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [storageConfig, queueConfig],
        }),
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        TypeOrmModule.forFeature([Video]),
        StorageModule,
        QueueModule,
        MediaModule,
      ],
      providers: [VideoProcessingConsumer],
    }).compile();
    dataSource = moduleRef.get(DataSource);
    queue = moduleRef.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
    await obliterateQueue(queue);
    await moduleRef.init(); // registers the BullMQ worker in-process
    producer = moduleRef.get(VideoProcessingProducer);
    storage = moduleRef.get(StorageService);
  }, 60_000);

  afterAll(async () => {
    await moduleRef.close();
    await obliterateQueue(queue).catch(() => undefined);
    await emptyBucket(s3);
    s3.destroy();
  });

  beforeEach(async () => {
    jest.restoreAllMocks();
    await cleanAllTables(dataSource);
    await emptyBucket(s3);
    const user = await dataSource.getRepository(User).save({
      email: `worker_${++counter}@example.com`,
      password: 'hashed',
    });
    channel = await dataSource.getRepository(Channel).save({
      name: `worker${counter}`,
      nickname: `worker${counter}`,
      user_id: user.id,
    });
  });

  const videos = () => dataSource.getRepository(Video);

  /** A `processing` video whose source object is already in the bucket (state right after complete). */
  const processingVideo = async (source: Buffer): Promise<Video> => {
    const id = randomUUID();
    await storage.putObject(sourceKey(id), source, 'video/mp4');
    return videos().save({
      id,
      public_id: randomUUID().replace(/-/g, '').slice(0, 11),
      channel_id: channel.id,
      title: 'aula',
      original_filename: 'aula.mp4',
      status: VideoStatus.PROCESSING,
      mime_type: 'video/mp4',
      size_bytes: source.length,
      source_key: sourceKey(id),
      upload_id: null,
    });
  };

  const waitFor = async (
    id: string,
    predicate: (v: Video) => boolean,
    timeoutMs = 30_000,
  ): Promise<Video> => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const video = await videos().findOneByOrFail({ id });
      if (predicate(video)) return video;
      if (Date.now() > deadline) {
        throw new Error(
          `Timed out waiting on video ${id} (status ${video.status})`,
        );
      }
      await new Promise((r) => setTimeout(r, 200));
    }
  };

  const settled = (v: Video) => v.status !== VideoStatus.PROCESSING;

  it('should move a valid video to ready with metadata and store its thumbnail', async () => {
    const video = await processingVideo(fixture);

    await producer.enqueue(video.id);
    const done = await waitFor(video.id, settled);

    expect(done.status).toBe(VideoStatus.READY);
    expect(Number(done.duration_seconds)).toBeGreaterThanOrEqual(2.9);
    expect(Number(done.duration_seconds)).toBeLessThanOrEqual(3.1);
    expect(done).toMatchObject({
      width: 640,
      height: 360,
      video_codec: 'h264',
      audio_codec: 'aac',
      thumbnail_key: thumbnailKey(video.id),
      failure_reason: null,
    });
    expect(done.metadata).toEqual(
      expect.objectContaining({
        format: expect.any(Object),
        streams: expect.any(Array),
      }),
    );
    expect(done.processed_at).toBeInstanceOf(Date);

    const thumb = await s3.send(
      new HeadObjectCommand({
        Bucket: TEST_BUCKET,
        Key: thumbnailKey(video.id),
      }),
    );
    expect(thumb.ContentType).toBe('image/jpeg');
    expect(thumb.ContentLength).toBeGreaterThan(0);
  }, 60_000);

  it('should fail a non-video source with SOURCE_UNREADABLE in a single attempt', async () => {
    const video = await processingVideo(
      Buffer.from('plain text pretending to be a video\n'),
    );

    await producer.enqueue(video.id);
    const done = await waitFor(video.id, settled);

    expect(done.status).toBe(VideoStatus.FAILED);
    expect(done.failure_reason).toBe('SOURCE_UNREADABLE');
    expect(done.processed_at).toBeInstanceOf(Date);
    const job = await queue.getJob(video.id);
    expect(job?.attemptsMade).toBe(1);
  }, 60_000);

  it('should retry a transient error and fail with PROCESSING_FAILED only after the third attempt', async () => {
    const video = await processingVideo(fixture);
    const presign = jest
      .spyOn(storage, 'presignGetObject')
      .mockRejectedValue(new Error('storage unavailable'));

    // Same job contract as the producer, with a short fixed backoff to keep the test fast.
    await queue.add(
      PROCESS_VIDEO_JOB,
      { videoId: video.id },
      { jobId: video.id, attempts: 3, backoff: { type: 'fixed', delay: 50 } },
    );
    const done = await waitFor(video.id, settled);

    expect(done.status).toBe(VideoStatus.FAILED);
    expect(done.failure_reason).toBe('PROCESSING_FAILED');
    expect(presign).toHaveBeenCalledTimes(3);
    expect((await queue.getJob(video.id))?.attemptsMade).toBe(3);
  }, 60_000);

  it('should leave a ready video and its thumbnail untouched on re-delivery', async () => {
    const video = await processingVideo(fixture);
    await producer.enqueue(video.id);
    const ready = await waitFor(video.id, settled);
    expect(ready.status).toBe(VideoStatus.READY);
    const thumbBefore = await s3.send(
      new HeadObjectCommand({
        Bucket: TEST_BUCKET,
        Key: thumbnailKey(video.id),
      }),
    );

    // A distinct jobId bypasses de-duplication, simulating a re-delivery.
    const redelivery = await queue.add(PROCESS_VIDEO_JOB, {
      videoId: video.id,
    });
    await waitForJob(redelivery.id as string);

    const after = await videos().findOneByOrFail({ id: video.id });
    expect(after.updated_at).toEqual(ready.updated_at);
    expect(after.processed_at).toEqual(ready.processed_at);
    const thumbAfter = await s3.send(
      new HeadObjectCommand({
        Bucket: TEST_BUCKET,
        Key: thumbnailKey(video.id),
      }),
    );
    expect(thumbAfter.ETag).toBe(thumbBefore.ETag);
    expect(thumbAfter.LastModified).toEqual(thumbBefore.LastModified);
  }, 60_000);

  const waitForJob = async (jobId: string, timeoutMs = 15_000) => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const state = await queue.getJobState(jobId);
      if (state === 'completed' || state === 'failed') return state;
      if (Date.now() > deadline)
        throw new Error(`Job ${jobId} stuck in ${state}`);
      await new Promise((r) => setTimeout(r, 100));
    }
  };
});
