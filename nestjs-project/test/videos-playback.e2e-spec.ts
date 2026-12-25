import request from 'supertest';
import { S3Client } from '@aws-sdk/client-s3';
import { randomUUID } from 'node:crypto';
import { Channel } from '../src/channels/entities/channel.entity';
import { StorageService } from '../src/storage/storage.service';
import { sourceKey } from '../src/storage/storage-keys';
import { cleanAllTables } from '../src/test/create-test-data-source';
import {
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

interface ErrorBody {
  error: string;
}

// ≥ 4 KiB with a non-repeating-at-1024 pattern so byte ranges are checked for real.
const FILE = Buffer.from(Array.from({ length: 6000 }, (_, i) => i % 251));

describe('videos-playback', () => {
  let ctx: VideosE2eContext;
  let s3: S3Client;
  let userA: AuthenticatedUser;
  let userB: AuthenticatedUser;
  let ready: Video;
  let processing: Video;
  let failed: Video;
  let counter = 0;

  beforeAll(async () => {
    ctx = await bootstrapVideosApp();
    s3 = createTestS3Client();
  });

  afterAll(async () => {
    await emptyBucket(s3);
    s3.destroy();
    await ctx.app.close();
  });

  const seedVideo = (
    channelId: string,
    status: VideoStatus,
    publicId: string,
  ): Promise<Video> => {
    const id = randomUUID();
    return ctx.dataSource.getRepository(Video).save({
      id,
      public_id: publicId,
      channel_id: channelId,
      title: 'aula',
      original_filename: 'aula.mp4',
      status,
      mime_type: 'video/mp4',
      size_bytes: FILE.length,
      source_key: sourceKey(id),
      upload_id: null,
    });
  };

  beforeEach(async () => {
    await cleanAllTables(ctx.dataSource);
    await emptyBucket(s3);
    counter++;
    userA = await createAuthenticatedUser(ctx, `play_a_${counter}@example.com`);
    userB = await createAuthenticatedUser(ctx, `play_b_${counter}@example.com`);
    const channel = await ctx.dataSource
      .getRepository(Channel)
      .findOneByOrFail({ user_id: userA.userId });

    ready = await seedVideo(channel.id, VideoStatus.READY, 'readyPlay01');
    processing = await seedVideo(
      channel.id,
      VideoStatus.PROCESSING,
      'procPlay001',
    );
    failed = await seedVideo(channel.id, VideoStatus.FAILED, 'failPlay001');
    await ctx.moduleRef
      .get(StorageService)
      .putObject(ready.source_key, FILE, 'video/mp4');
  });

  // supertest does not follow redirects unless asked to.
  const get = (path: string, token: string | null = userA.accessToken) => {
    const req = request(ctx.app.getHttpServer()).get(path);
    if (token) req.set('Authorization', `Bearer ${token}`);
    return req;
  };

  const publicHost = () =>
    new URL(process.env.S3_PUBLIC_ENDPOINT ?? 'http://localhost:9000').host;

  // 1. Streaming

  test('stream-retorna-302-para-url-publica', async () => {
    const res = await get(`/videos/${ready.public_id}/stream`);

    expect(res.status).toBe(302);
    expect(new URL(res.headers.location).host).toBe(publicHost());
    expect(res.headers['cache-control']).toBe('no-store');
  });

  test('url-de-stream-atende-range-com-206', async () => {
    const redirect = await get(`/videos/${ready.public_id}/stream`);
    expect(redirect.status).toBe(302);

    const res = await requestPresigned(redirect.headers.location, {
      headers: { Range: 'bytes=0-1023' },
    });

    expect(res.status).toBe(206);
    expect(res.headers['content-range']).toBe(`bytes 0-1023/${FILE.length}`);
    expect(res.body).toHaveLength(1024);
    expect(res.body.equals(FILE.subarray(0, 1024))).toBe(true);
  });

  // 2. Download

  test('download-forca-attachment-com-nome-original', async () => {
    const redirect = await get(`/videos/${ready.public_id}/download`);
    expect(redirect.status).toBe(302);
    expect(redirect.headers.location).toEqual(expect.any(String));

    const res = await requestPresigned(redirect.headers.location);

    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toBe(
      'attachment; filename="aula.mp4"',
    );
    expect(res.body.equals(FILE)).toBe(true);
  });

  // 3. Estado e ownership

  test('stream-e-download-de-video-nao-pronto-retornam-409', async () => {
    const stream = await get(`/videos/${processing.public_id}/stream`);
    expect(stream.status).toBe(409);
    expect((stream.body as ErrorBody).error).toBe('VIDEO_NOT_READY');

    const download = await get(`/videos/${failed.public_id}/download`);
    expect(download.status).toBe(409);
    expect((download.body as ErrorBody).error).toBe('VIDEO_NOT_READY');
  });

  test('stream-e-download-de-outro-usuario-ou-sem-token', async () => {
    const stream = await get(
      `/videos/${ready.public_id}/stream`,
      userB.accessToken,
    );
    expect(stream.status).toBe(404);
    expect((stream.body as ErrorBody).error).toBe('VIDEO_NOT_FOUND');

    const download = await get(
      `/videos/${ready.public_id}/download`,
      userB.accessToken,
    );
    expect(download.status).toBe(404);
    expect((download.body as ErrorBody).error).toBe('VIDEO_NOT_FOUND');

    const anonymous = await get(`/videos/${ready.public_id}/stream`, null);
    expect(anonymous.status).toBe(401);
  });
});
