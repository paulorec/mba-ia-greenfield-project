import { Test, TestingModule } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import {
  DeleteBucketCommand,
  GetBucketLifecycleConfigurationCommand,
  HeadBucketCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import storageConfig from '../config/storage.config';
import { StorageModule } from './storage.module';
import { StorageService } from './storage.service';
import { sourceKey } from './storage-keys';
import {
  TEST_BUCKET,
  createTestS3Client,
  emptyBucket,
  requestPresigned,
  useTestBucket,
} from '../test/storage';

const MIB = 1024 * 1024;

describe('StorageService (integration — MinIO)', () => {
  let moduleRef: TestingModule;
  let storage: StorageService;
  let s3: S3Client;

  beforeAll(async () => {
    useTestBucket();
    process.env.S3_PUBLIC_ENDPOINT = 'http://localhost:9000';
    // MinIO rejects the AbortIncompleteMultipartUpload-only rule; the AWS S3 path
    // (flag true) is covered by storage.service.spec.ts.
    process.env.S3_APPLY_LIFECYCLE = 'false';
    s3 = createTestS3Client();

    // Start from a bucket that does not exist to exercise the bootstrap path.
    await emptyBucket(s3);
    await s3
      .send(new DeleteBucketCommand({ Bucket: TEST_BUCKET }))
      .catch((error: { name?: string }) => {
        if (error.name !== 'NoSuchBucket') throw error;
      });

    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
      ],
    }).compile();
    await moduleRef.init(); // runs onModuleInit → ensureBucket
    storage = moduleRef.get(StorageService);
  });

  afterEach(async () => {
    await emptyBucket(s3);
  });

  afterAll(async () => {
    await moduleRef.close();
    s3.destroy();
  });

  describe('bucket bootstrap', () => {
    it('should create the missing bucket at module init without a lifecycle rule on MinIO', async () => {
      await expect(
        s3.send(new HeadBucketCommand({ Bucket: TEST_BUCKET })),
      ).resolves.toBeDefined();
      await expect(
        s3.send(
          new GetBucketLifecycleConfigurationCommand({ Bucket: TEST_BUCKET }),
        ),
      ).rejects.toMatchObject({ name: 'NoSuchLifecycleConfiguration' });
    });

    it('should be idempotent when run again on an existing bucket', async () => {
      await expect(storage.ensureBucket()).resolves.toBeUndefined();
      await expect(storage.ensureBucket()).resolves.toBeUndefined();
    });
  });

  describe('multipart upload via presigned part URLs', () => {
    it('should assemble the object from parts uploaded with presigned PUTs', async () => {
      const key = sourceKey(randomUUID());
      const part1 = Buffer.alloc(5 * MIB, 1);
      const part2 = Buffer.alloc(1024, 2);

      const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
      const urls = await storage.presignUploadParts(key, uploadId, 2, 600);
      expect(urls.map((u) => u.partNumber)).toEqual([1, 2]);

      for (const [index, body] of [part1, part2].entries()) {
        const res = await requestPresigned(urls[index].url, {
          method: 'PUT',
          body,
        });
        expect(res.status).toBe(200);
        expect(res.headers.etag).toBeDefined();
      }

      const parts = await storage.listParts(key, uploadId);
      expect(parts.map((p) => p.partNumber)).toEqual([1, 2]);

      await storage.completeMultipartUpload(key, uploadId, parts.reverse());
      expect(await storage.headObject(key)).toBe(part1.length + part2.length);
    });

    it('should remove an in-progress upload on abort', async () => {
      const key = sourceKey(randomUUID());
      const uploadId = await storage.createMultipartUpload(key, 'video/mp4');

      await storage.abortMultipartUpload(key, uploadId);

      await expect(storage.listParts(key, uploadId)).rejects.toMatchObject({
        name: 'NoSuchUpload',
      });
    });

    it('should return null from headObject when the object does not exist', async () => {
      expect(await storage.headObject(sourceKey(randomUUID()))).toBeNull();
    });
  });

  describe('presigned URLs', () => {
    it('should sign client URLs with the public host and worker URLs with the internal host', async () => {
      const key = sourceKey(randomUUID());
      const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
      const [part] = await storage.presignUploadParts(key, uploadId, 1, 600);
      const publicGet = await storage.presignGetObject(key, {
        client: 'public',
        ttlSeconds: 600,
      });
      const internalGet = await storage.presignGetObject(key, {
        client: 'internal',
        ttlSeconds: 600,
      });

      expect(new URL(part.url).host).toBe('localhost:9000');
      expect(new URL(publicGet).host).toBe('localhost:9000');
      expect(new URL(internalGet).host).toBe('minio:9000');
    });

    it('should serve Range requests with 206 and honor the signed Content-Disposition', async () => {
      const key = sourceKey(randomUUID());
      const body = Buffer.from(Array.from({ length: 4096 }, (_, i) => i % 256));
      await storage.putObject(key, body, 'video/mp4');

      const streamUrl = await storage.presignGetObject(key, {
        client: 'public',
        ttlSeconds: 600,
        contentType: 'video/mp4',
      });
      const ranged = await requestPresigned(streamUrl, {
        headers: { Range: 'bytes=0-99' },
      });
      expect(ranged.status).toBe(206);
      expect(ranged.headers['content-range']).toBe('bytes 0-99/4096');
      expect(ranged.body.equals(body.subarray(0, 100))).toBe(true);

      const downloadUrl = await storage.presignGetObject(key, {
        client: 'public',
        ttlSeconds: 600,
        contentDisposition: 'attachment; filename="aula.mp4"',
      });
      const download = await requestPresigned(downloadUrl);
      expect(download.status).toBe(200);
      expect(download.headers['content-disposition']).toBe(
        'attachment; filename="aula.mp4"',
      );
      expect(download.body.length).toBe(4096);
    });
  });
});
