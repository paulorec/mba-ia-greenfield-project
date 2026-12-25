import { Test, TestingModule } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { getQueueToken } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import queueConfig from '../config/queue.config';
import { QueueModule } from './queue.module';
import { PROCESS_VIDEO_JOB, VIDEO_PROCESSING_QUEUE } from './queue.constants';
import { VideoProcessingProducer } from './video-processing.producer';
import {
  TEST_QUEUE_PREFIX,
  obliterateQueue,
  useTestQueuePrefix,
} from '../test/queue';

describe('VideoProcessingProducer (integration — Redis)', () => {
  let moduleRef: TestingModule;
  let producer: VideoProcessingProducer;
  let queue: Queue;

  beforeAll(async () => {
    useTestQueuePrefix();
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [queueConfig] }),
        QueueModule,
      ],
    }).compile();
    producer = moduleRef.get(VideoProcessingProducer);
    queue = moduleRef.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
  });

  beforeEach(async () => {
    await obliterateQueue(queue);
  });

  afterAll(async () => {
    await obliterateQueue(queue);
    await moduleRef.close();
  });

  it('should enqueue a process-video job with the { videoId } payload', async () => {
    const videoId = randomUUID();

    await producer.enqueue(videoId);

    const jobs = await queue.getJobs(['waiting']);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].name).toBe(PROCESS_VIDEO_JOB);
    expect(jobs[0].data).toEqual({ videoId });
    expect(jobs[0].id).toBe(videoId);
  });

  it('should create the job with 3 attempts and exponential backoff', async () => {
    const videoId = randomUUID();

    await producer.enqueue(videoId);

    const job = await queue.getJob(videoId);
    expect(job?.opts.attempts).toBe(3);
    expect(job?.opts.backoff).toEqual({ type: 'exponential', delay: 5000 });
  });

  it('should de-duplicate repeated enqueues for the same video', async () => {
    const videoId = randomUUID();

    await producer.enqueue(videoId);
    await producer.enqueue(videoId);

    expect(await queue.getJobs(['waiting'])).toHaveLength(1);
  });

  it('should store jobs under the test prefix only', async () => {
    const videoId = randomUUID();
    const developmentQueue = new Queue(VIDEO_PROCESSING_QUEUE, {
      connection: queue.opts.connection,
      prefix: 'bull',
    });

    await producer.enqueue(videoId);

    expect(queue.opts.prefix).toBe(TEST_QUEUE_PREFIX);
    expect(await queue.getJob(videoId)).toBeDefined();
    expect(await developmentQueue.getJob(videoId)).toBeUndefined();
    await developmentQueue.close();
  });
});
