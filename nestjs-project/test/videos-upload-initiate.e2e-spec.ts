import request from 'supertest';
import { S3Client } from '@aws-sdk/client-s3';
import { Channel } from '../src/channels/entities/channel.entity';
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

interface InitiateBody {
  videoId: string;
  publicId: string;
  status: string;
  uploadId: string;
  partSize: number;
  parts: { partNumber: number; url: string }[];
  expiresAt: string;
}

describe('videos-upload-initiate', () => {
  let ctx: VideosE2eContext;
  let s3: S3Client;
  let user: AuthenticatedUser;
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

  beforeEach(async () => {
    await cleanAllTables(ctx.dataSource);
    await emptyBucket(s3);
    user = await createAuthenticatedUser(
      ctx,
      `initiate_${++counter}@example.com`,
    );
  });

  const initiate = (body: object, token: string | null = user.accessToken) => {
    const req = request(ctx.app.getHttpServer()).post('/videos/uploads');
    if (token) req.set('Authorization', `Bearer ${token}`);
    return req.send(body);
  };

  const videos = () => ctx.dataSource.getRepository(Video);

  // 1. Iniciar upload com pré-cadastro do rascunho

  test('initiate-retorna-201-com-partes-pre-assinadas', async () => {
    const res = await initiate({
      fileName: 'aula.mp4',
      contentType: 'video/mp4',
      size: 157286400,
    });

    expect(res.status).toBe(201);
    const body = res.body as InitiateBody;
    expect(body.videoId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(body.publicId).toMatch(/^[A-Za-z0-9_-]{11}$/);
    expect(body.status).toBe('draft');
    expect(body.uploadId).toEqual(expect.any(String));
    expect(body.uploadId.length).toBeGreaterThan(0);
    expect(body.partSize).toBe(67108864);
    expect(new Date(body.expiresAt).toISOString()).toBe(body.expiresAt);
    expect(body.parts.map((p) => p.partNumber)).toEqual([1, 2, 3]);
    body.parts.forEach((p) => expect(p.url).toEqual(expect.any(String)));
  });

  test('initiate-persiste-draft-no-canal-do-usuario', async () => {
    const res = await initiate({
      fileName: 'aula.mp4',
      contentType: 'video/mp4',
      size: 157286400,
    });
    expect(res.status).toBe(201);
    const body = res.body as InitiateBody;

    const video = await videos().findOneByOrFail({ id: body.videoId });
    const channel = await ctx.dataSource
      .getRepository(Channel)
      .findOneByOrFail({ user_id: user.userId });
    expect(video).toMatchObject({
      status: VideoStatus.DRAFT,
      title: 'aula',
      original_filename: 'aula.mp4',
      mime_type: 'video/mp4',
      size_bytes: 157286400,
      upload_id: body.uploadId,
      channel_id: channel.id,
    });

    const titled = await initiate({
      fileName: 'aula.mp4',
      contentType: 'video/mp4',
      size: 1024,
      title: 'Minha aula',
    });
    expect(titled.status).toBe(201);
    const titledVideo = await videos().findOneByOrFail({
      id: (titled.body as InitiateBody).videoId,
    });
    expect(titledVideo.title).toBe('Minha aula');
  });

  // 2. Limites de tamanho e tipo

  test('initiate-rejeita-acima-de-10gib-e-aceita-no-limite', async () => {
    const tooLarge = await initiate({
      fileName: 'grande.mp4',
      contentType: 'video/mp4',
      size: 10737418241,
    });
    expect(tooLarge.status).toBe(413);
    expect(tooLarge.body).toMatchObject({ error: 'FILE_TOO_LARGE' });
    expect(await videos().count()).toBe(0);

    const atLimit = await initiate({
      fileName: 'grande.mp4',
      contentType: 'video/mp4',
      size: 10737418240,
    });
    expect(atLimit.status).toBe(201);
    expect((atLimit.body as InitiateBody).parts).toHaveLength(160);
  });

  test('initiate-rejeita-content-type-nao-video', async () => {
    const res = await initiate({
      fileName: 'foto.png',
      contentType: 'image/png',
      size: 1024,
    });

    expect(res.status).toBe(415);
    expect(res.body).toMatchObject({ error: 'UNSUPPORTED_MEDIA_TYPE' });
    expect(await videos().count()).toBe(0);
  });

  // 3. Validação e autenticação

  test('initiate-400-sem-filename-e-401-sem-token', async () => {
    const missingFileName = await initiate({
      contentType: 'video/mp4',
      size: 1024,
    });
    expect(missingFileName.status).toBe(400);
    expect(missingFileName.body).toMatchObject({ error: 'VALIDATION_ERROR' });

    const noToken = await initiate(
      { fileName: 'aula.mp4', contentType: 'video/mp4', size: 1024 },
      null,
    );
    expect(noToken.status).toBe(401);
  });

  // 4. Upload direto ao storage

  test('urls-das-partes-usam-host-publico-e-aceitam-put', async () => {
    const res = await initiate({
      fileName: 'aula.mp4',
      contentType: 'video/mp4',
      size: 1048576,
    });
    expect(res.status).toBe(201);
    const [part] = (res.body as InitiateBody).parts;

    expect(new URL(part.url).host).toBe(
      new URL(process.env.S3_PUBLIC_ENDPOINT ?? 'http://localhost:9000').host,
    );

    const put = await requestPresigned(part.url, {
      method: 'PUT',
      body: Buffer.alloc(1048576, 7),
    });
    expect(put.status).toBe(200);
    expect(put.headers.etag).toBeDefined();
  });
});
