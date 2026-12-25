import request from 'supertest';
import { getQueueToken } from '@nestjs/bullmq';
import {
  HeadObjectCommand,
  ListPartsCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { Queue } from 'bullmq';
import {
  PROCESS_VIDEO_JOB,
  VIDEO_PROCESSING_QUEUE,
} from '../src/queue/queue.constants';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { obliterateQueue } from '../src/test/queue';
import {
  TEST_BUCKET,
  createTestS3Client,
  emptyBucket,
  requestPresigned,
} from '../src/test/storage';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';
import {
  AuthenticatedUser,
  VideosE2eContext,
  bootstrapVideosApp,
  createAuthenticatedUser,
} from './helpers/videos-e2e';

interface InitiateBody {
  videoId: string;
  publicId: string;
  uploadId: string;
  parts: { partNumber: number; url: string }[];
}

interface ErrorBody {
  error: string;
}

const FILE = Buffer.alloc(2048, 3);

describe('videos-upload-complete-abort', () => {
  let ctx: VideosE2eContext;
  let s3: S3Client;
  let queue: Queue;
  let userA: AuthenticatedUser;
  let userB: AuthenticatedUser;
  let counter = 0;

  beforeAll(async () => {
    ctx = await bootstrapVideosApp();
    s3 = createTestS3Client();
    queue = ctx.moduleRef.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
  });

  afterAll(async () => {
    await emptyBucket(s3);
    await obliterateQueue(queue);
    s3.destroy();
    await ctx.app.close();
  });

  beforeEach(async () => {
    await cleanAllTables(ctx.dataSource);
    await emptyBucket(s3);
    await obliterateQueue(queue);
    counter++;
    userA = await createAuthenticatedUser(
      ctx,
      `complete_a_${counter}@example.com`,
    );
    userB = await createAuthenticatedUser(
      ctx,
      `complete_b_${counter}@example.com`,
    );
  });

  const server = () => ctx.app.getHttpServer();
  const videos = () => ctx.dataSource.getRepository(Video);
  const waitingJobs = () =>
    queue.getJobs(['waiting', 'prioritized', 'delayed']);

  const initiate = async (token = userA.accessToken) => {
    const res = await request(server())
      .post('/videos/uploads')
      .set('Authorization', `Bearer ${token}`)
      .send({
        fileName: 'aula.mp4',
        contentType: 'video/mp4',
        size: FILE.length,
      });
    expect(res.status).toBe(201);
    return res.body as InitiateBody;
  };

  const uploadParts = async (started: InitiateBody) => {
    for (const part of started.parts) {
      const res = await requestPresigned(part.url, {
        method: 'PUT',
        body: FILE,
      });
      expect(res.status).toBe(200);
    }
  };

  const complete = (id: string, token = userA.accessToken) =>
    request(server())
      .post(`/videos/${id}/uploads/complete`)
      .set('Authorization', `Bearer ${token}`);

  const abort = (id: string, token = userA.accessToken) =>
    request(server())
      .delete(`/videos/${id}/uploads`)
      .set('Authorization', `Bearer ${token}`);

  // 1. Concluir upload e disparar processamento

  test('complete-retorna-202-e-marca-processing', async () => {
    const started = await initiate();
    await uploadParts(started);

    const res = await complete(started.videoId);

    expect(res.status).toBe(202);
    expect(res.body).toEqual({
      videoId: started.videoId,
      publicId: started.publicId,
      status: 'processing',
    });
    const video = await videos().findOneByOrFail({ id: started.videoId });
    expect(video.status).toBe(VideoStatus.PROCESSING);
    expect(video.upload_id).toBeNull();
    const head = await s3.send(
      new HeadObjectCommand({
        Bucket: TEST_BUCKET,
        Key: `videos/${started.videoId}/source`,
      }),
    );
    expect(head.ContentLength).toBe(FILE.length);
  });

  test('complete-enfileira-job-process-video', async () => {
    const started = await initiate();
    await uploadParts(started);

    const res = await complete(started.videoId);
    expect(res.status).toBe(202);

    const jobs = await waitingJobs();
    expect(jobs).toHaveLength(1);
    expect(jobs[0].name).toBe(PROCESS_VIDEO_JOB);
    expect(jobs[0].data).toEqual({ videoId: started.videoId });
    expect(jobs[0].id).toBe(started.videoId);
  });

  test('complete-repetido-retorna-409-sem-segundo-job', async () => {
    const started = await initiate();
    await uploadParts(started);

    const first = await complete(started.videoId);
    expect(first.status).toBe(202);

    const second = await complete(started.videoId);
    expect(second.status).toBe(409);
    expect((second.body as ErrorBody).error).toBe('INVALID_VIDEO_STATE');

    const jobs = await waitingJobs();
    expect(jobs.filter((j) => j.data.videoId === started.videoId)).toHaveLength(
      1,
    );
  });

  test('complete-sem-partes-retorna-409-upload-incomplete', async () => {
    const started = await initiate();

    const res = await complete(started.videoId);

    expect(res.status).toBe(409);
    expect((res.body as ErrorBody).error).toBe('UPLOAD_INCOMPLETE');
    expect(await videos().findOneBy({ id: started.videoId })).toBeNull();
    expect(await waitingJobs()).toHaveLength(0);
  });

  // 2. Ownership e validação

  test('complete-e-abort-de-outro-usuario-retornam-404', async () => {
    const started = await initiate(userA.accessToken);

    const completeRes = await complete(started.videoId, userB.accessToken);
    expect(completeRes.status).toBe(404);
    expect((completeRes.body as ErrorBody).error).toBe('VIDEO_NOT_FOUND');

    const abortRes = await abort(started.videoId, userB.accessToken);
    expect(abortRes.status).toBe(404);
    expect((abortRes.body as ErrorBody).error).toBe('VIDEO_NOT_FOUND');

    const video = await videos().findOneByOrFail({ id: started.videoId });
    expect(video.status).toBe(VideoStatus.DRAFT);
  });

  test('id-que-nao-e-uuid-retorna-400', async () => {
    const res = await complete('not-a-uuid');

    expect(res.status).toBe(400);
    expect((res.body as ErrorBody).error).toBe('VALIDATION_ERROR');
  });

  // 3. Cancelar upload

  test('abort-remove-draft-e-409-fora-de-draft', async () => {
    const x = await initiate();

    const abortX = await abort(x.videoId);
    expect(abortX.status).toBe(204);
    expect(await videos().findOneBy({ id: x.videoId })).toBeNull();
    await expect(
      s3.send(
        new ListPartsCommand({
          Bucket: TEST_BUCKET,
          Key: `videos/${x.videoId}/source`,
          UploadId: x.uploadId,
        }),
      ),
    ).rejects.toMatchObject({ name: 'NoSuchUpload' });

    const y = await initiate();
    await uploadParts(y);
    expect((await complete(y.videoId)).status).toBe(202);

    const abortY = await abort(y.videoId);
    expect(abortY.status).toBe(409);
    expect((abortY.body as ErrorBody).error).toBe('INVALID_VIDEO_STATE');
  });
});
