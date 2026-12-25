import request from 'supertest';
import { S3Client } from '@aws-sdk/client-s3';
import { randomUUID } from 'node:crypto';
import { Channel } from '../src/channels/entities/channel.entity';
import { StorageService } from '../src/storage/storage.service';
import { thumbnailKey, sourceKey } from '../src/storage/storage-keys';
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

interface VideoBody {
  videoId: string;
  publicId: string;
  title: string;
  originalFilename: string;
  status: string;
  mimeType: string;
  sizeBytes: number;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  failureReason: string | null;
  thumbnailUrl: string | null;
  createdAt: string;
  processedAt: string | null;
}

// Smallest valid JPEG header bytes are enough: the test checks the served Content-Type.
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);

describe('videos-get', () => {
  let ctx: VideosE2eContext;
  let s3: S3Client;
  let userA: AuthenticatedUser;
  let userB: AuthenticatedUser;
  let seeded: Record<VideoStatus, Video>;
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

  const seedVideo = async (
    channelId: string,
    status: VideoStatus,
    extra: Partial<Video> = {},
  ): Promise<Video> => {
    const id = randomUUID();
    return ctx.dataSource.getRepository(Video).save({
      id,
      public_id: `${status.slice(0, 4)}${counter}`.padEnd(11, 'x').slice(0, 11),
      channel_id: channelId,
      title: `aula ${status}`,
      original_filename: 'aula.mp4',
      status,
      mime_type: 'video/mp4',
      size_bytes: 157286400,
      source_key: sourceKey(id),
      upload_id: status === VideoStatus.DRAFT ? 'upload-id' : null,
      ...extra,
    });
  };

  beforeEach(async () => {
    await cleanAllTables(ctx.dataSource);
    await emptyBucket(s3);
    counter++;
    userA = await createAuthenticatedUser(ctx, `get_a_${counter}@example.com`);
    userB = await createAuthenticatedUser(ctx, `get_b_${counter}@example.com`);
    const channel = await ctx.dataSource
      .getRepository(Channel)
      .findOneByOrFail({ user_id: userA.userId });

    const readyId = randomUUID();
    await ctx.moduleRef
      .get(StorageService)
      .putObject(thumbnailKey(readyId), JPEG, 'image/jpeg');

    seeded = {
      [VideoStatus.DRAFT]: await seedVideo(channel.id, VideoStatus.DRAFT),
      [VideoStatus.PROCESSING]: await seedVideo(
        channel.id,
        VideoStatus.PROCESSING,
      ),
      [VideoStatus.READY]: await seedVideo(channel.id, VideoStatus.READY, {
        id: readyId,
        source_key: sourceKey(readyId),
        duration_seconds: 3.003,
        width: 640,
        height: 360,
        video_codec: 'h264',
        audio_codec: 'aac',
        metadata: { format: {}, streams: [] },
        thumbnail_key: thumbnailKey(readyId),
        processed_at: new Date(),
      }),
      [VideoStatus.FAILED]: await seedVideo(channel.id, VideoStatus.FAILED, {
        failure_reason: 'SOURCE_UNREADABLE',
        processed_at: new Date(),
      }),
    };
  });

  const get = (publicId: string, token: string | null = userA.accessToken) => {
    const req = request(ctx.app.getHttpServer()).get(`/videos/${publicId}`);
    if (token) req.set('Authorization', `Bearer ${token}`);
    return req;
  };

  // 1. Consultar vídeo do dono

  test('get-retorna-200-com-campos-do-contrato', async () => {
    const draft = seeded[VideoStatus.DRAFT];

    const res = await get(draft.public_id);

    expect(res.status).toBe(200);
    const body = res.body as VideoBody;
    expect(body).toMatchObject({
      videoId: draft.id,
      publicId: draft.public_id,
      title: 'aula draft',
      originalFilename: 'aula.mp4',
      status: 'draft',
      mimeType: 'video/mp4',
      sizeBytes: 157286400,
    });
    expect(new Date(body.createdAt).toISOString()).toBe(body.createdAt);
    for (const key of [
      'durationSeconds',
      'width',
      'height',
      'videoCodec',
      'audioCodec',
      'failureReason',
      'thumbnailUrl',
      'processedAt',
    ]) {
      expect(body).toHaveProperty(key);
    }
  });

  test('get-ready-traz-metadados-e-thumbnail-url', async () => {
    const res = await get(seeded[VideoStatus.READY].public_id);

    expect(res.status).toBe(200);
    const body = res.body as VideoBody;
    expect(body.status).toBe('ready');
    expect(body.durationSeconds).toBeCloseTo(3.003);
    expect(body.width).toBe(640);
    expect(body.height).toBe(360);
    expect(body.processedAt).not.toBeNull();
    expect(body.thumbnailUrl).not.toBeNull();
    const publicHost = new URL(
      process.env.S3_PUBLIC_ENDPOINT ?? 'http://localhost:9000',
    ).host;
    expect(new URL(body.thumbnailUrl as string).host).toBe(publicHost);

    const thumb = await requestPresigned(body.thumbnailUrl as string);
    expect(thumb.status).toBe(200);
    expect(thumb.headers['content-type']).toBe('image/jpeg');
  });

  test('get-draft-e-processing-sem-metadados', async () => {
    const res = await get(seeded[VideoStatus.PROCESSING].public_id);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'processing',
      durationSeconds: null,
      thumbnailUrl: null,
    });
  });

  test('get-failed-traz-failure-reason', async () => {
    const res = await get(seeded[VideoStatus.FAILED].public_id);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'failed',
      failureReason: 'SOURCE_UNREADABLE',
    });
  });

  // 2. Ownership e autenticação

  test('get-de-outro-usuario-inexistente-e-sem-token', async () => {
    const publicId = seeded[VideoStatus.READY].public_id;

    const otherUser = await get(publicId, userB.accessToken);
    expect(otherUser.status).toBe(404);
    expect((otherUser.body as { error: string }).error).toBe('VIDEO_NOT_FOUND');

    const missing = await get('AAAAAAAAAAA');
    expect(missing.status).toBe(404);
    expect((missing.body as { error: string }).error).toBe('VIDEO_NOT_FOUND');

    const anonymous = await get(publicId, null);
    expect(anonymous.status).toBe(401);
  });
});
