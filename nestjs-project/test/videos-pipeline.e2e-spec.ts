import request from 'supertest';
import { INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getQueueToken } from '@nestjs/bullmq';
import { S3Client } from '@aws-sdk/client-s3';
import { Queue } from 'bullmq';
import { VIDEO_PROCESSING_QUEUE } from '../src/queue/queue.constants';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { obliterateQueue } from '../src/test/queue';
import {
  createTestS3Client,
  emptyBucket,
  requestPresigned,
} from '../src/test/storage';
import { createVideoFixture } from '../src/test/video-fixture';
import { WorkerModule } from '../src/worker/worker.module';
import {
  AuthenticatedUser,
  VideosE2eContext,
  bootstrapVideosApp,
  createAuthenticatedUser,
} from './helpers/videos-e2e';

/** S3 minimum part size — lets a few-MiB fixture be uploaded in 2 real parts. */
const PART_SIZE = 5 * 1024 * 1024;
const JPEG_MAGIC = Buffer.from([0xff, 0xd8]);

interface InitiateBody {
  videoId: string;
  publicId: string;
  partSize: number;
  parts: { partNumber: number; url: string }[];
}

interface VideoBody {
  publicId: string;
  status: string;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  failureReason: string | null;
  thumbnailUrl: string | null;
}

describe('videos-pipeline', () => {
  let ctx: VideosE2eContext;
  let worker: INestApplicationContext;
  let queue: Queue;
  let s3: S3Client;
  let user: AuthenticatedUser;
  let fixture: Buffer;
  let twoPartFixture: Buffer;
  const previousPartSize = process.env.UPLOAD_PART_SIZE_BYTES;

  beforeAll(async () => {
    process.env.UPLOAD_PART_SIZE_BYTES = String(PART_SIZE);
    // Test bucket + test queue prefix are set by the helper before AppModule boots;
    // the worker below is created afterwards, so it reads the same test-scoped env.
    ctx = await bootstrapVideosApp();
    worker = await NestFactory.createApplicationContext(WorkerModule, {
      logger: ['error', 'warn'],
    });
    queue = ctx.moduleRef.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
    s3 = createTestS3Client();

    [fixture, twoPartFixture] = await Promise.all([
      createVideoFixture(),
      createVideoFixture({ videoBitrate: '20M' }),
    ]);
    expect(twoPartFixture.length).toBeGreaterThan(PART_SIZE);
    expect(twoPartFixture.length).toBeLessThanOrEqual(2 * PART_SIZE);
  }, 90_000);

  afterAll(async () => {
    await worker.close();
    await obliterateQueue(queue);
    await emptyBucket(s3);
    s3.destroy();
    await ctx.app.close();
    process.env.UPLOAD_PART_SIZE_BYTES = previousPartSize;
  });

  beforeEach(async () => {
    await cleanAllTables(ctx.dataSource);
    await emptyBucket(s3);
    await obliterateQueue(queue);
    user = await createAuthenticatedUser(
      ctx,
      `pipeline_${Date.now()}@example.com`,
    );
  });

  const server = () => ctx.app.getHttpServer();
  const auth = () => ({ Authorization: `Bearer ${user.accessToken}` });

  /** Client side of the handshake: initiate → PUT each part to storage → complete. */
  const uploadVideo = async (file: Buffer, fileName = 'aula.mp4') => {
    const initiated = await request(server())
      .post('/videos/uploads')
      .set(auth())
      .send({ fileName, contentType: 'video/mp4', size: file.length });
    expect(initiated.status).toBe(201);
    const body = initiated.body as InitiateBody;

    for (const part of body.parts) {
      const start = (part.partNumber - 1) * body.partSize;
      const res = await requestPresigned(part.url, {
        method: 'PUT',
        body: file.subarray(start, start + body.partSize),
      });
      expect(res.status).toBe(200);
    }

    const completed = await request(server())
      .post(`/videos/${body.videoId}/uploads/complete`)
      .set(auth());
    expect(completed.status).toBe(202);
    return body;
  };

  /** Polls the public status endpoint until processing settles. */
  const waitUntilSettled = async (
    publicId: string,
    timeoutMs = 60_000,
  ): Promise<VideoBody> => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const res = await request(server())
        .get(`/videos/${publicId}`)
        .set(auth());
      expect(res.status).toBe(200);
      const video = res.body as VideoBody;
      if (video.status === 'ready' || video.status === 'failed') return video;
      if (Date.now() > deadline) {
        throw new Error(
          `Video ${publicId} still ${video.status} after ${timeoutMs}ms`,
        );
      }
      await new Promise((r) => setTimeout(r, 250));
    }
  };

  test('upload-em-2-partes-processa-e-faz-streaming', async () => {
    const upload = await uploadVideo(twoPartFixture);
    expect(upload.parts).toHaveLength(2);

    const video = await waitUntilSettled(upload.publicId);

    expect(video.status).toBe('ready');
    expect(video.durationSeconds).toBeGreaterThanOrEqual(2.9);
    expect(video.durationSeconds).toBeLessThanOrEqual(3.1);
    expect(video.width).toBe(640);
    expect(video.height).toBe(360);

    const thumb = await requestPresigned(video.thumbnailUrl as string);
    expect(thumb.status).toBe(200);
    expect(thumb.headers['content-type']).toBe('image/jpeg');
    expect(thumb.body.subarray(0, 2)).toEqual(JPEG_MAGIC);

    const stream = await request(server())
      .get(`/videos/${upload.publicId}/stream`)
      .set(auth());
    expect(stream.status).toBe(302);
    const range = await requestPresigned(stream.headers.location, {
      headers: { Range: 'bytes=0-1023' },
    });
    expect(range.status).toBe(206);
    expect(range.headers['content-range']).toBe(
      `bytes 0-1023/${twoPartFixture.length}`,
    );
    expect(range.body.equals(twoPartFixture.subarray(0, 1024))).toBe(true);

    const download = await request(server())
      .get(`/videos/${upload.publicId}/download`)
      .set(auth());
    expect(download.status).toBe(302);
    const file = await requestPresigned(download.headers.location);
    expect(file.status).toBe(200);
    expect(file.headers['content-disposition']).toBe(
      'attachment; filename="aula.mp4"',
    );
    expect(file.body.equals(twoPartFixture)).toBe(true);
  }, 120_000);

  test('arquivo-nao-video-termina-failed-source-unreadable', async () => {
    const upload = await uploadVideo(
      Buffer.from('this is plain text uploaded as video/mp4\n'.repeat(50)),
      'fake.mp4',
    );

    const video = await waitUntilSettled(upload.publicId);

    expect(video.status).toBe('failed');
    expect(video.failureReason).toBe('SOURCE_UNREADABLE');
    expect(video.thumbnailUrl).toBeNull();
  }, 120_000);

  test('uploads-concorrentes-recebem-public-ids-distintos-e-ficam-ready', async () => {
    const [a, b] = await Promise.all([
      uploadVideo(fixture, 'a.mp4'),
      uploadVideo(fixture, 'b.mp4'),
    ]);
    expect(a.publicId).not.toBe(b.publicId);

    const [videoA, videoB] = await Promise.all([
      waitUntilSettled(a.publicId),
      waitUntilSettled(b.publicId),
    ]);

    expect(videoA.status).toBe('ready');
    expect(videoB.status).toBe('ready');
  }, 120_000);
});
