import {
  CreateBucketCommand,
  HeadBucketCommand,
  PutBucketLifecycleConfigurationCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { StorageService } from './storage.service';

const notFound = () =>
  new S3ServiceException({
    name: 'NotFound',
    $fault: 'client',
    $metadata: { httpStatusCode: 404 },
    message: 'Not Found',
  });

describe('StorageService', () => {
  let send: jest.Mock;
  const build = (applyLifecycle: boolean) => {
    const client = { send } as unknown as S3Client;
    return new StorageService(client, client, {
      endpoint: 'http://minio:9000',
      publicEndpoint: 'http://localhost:9000',
      region: 'us-east-1',
      accessKey: 'key',
      secretKey: 'secret',
      bucket: 'videos-bucket',
      applyLifecycle,
    });
  };
  const commands = () => send.mock.calls.map(([command]) => command as object);

  beforeEach(() => {
    send = jest.fn().mockResolvedValue({});
  });

  describe('ensureBucket', () => {
    it('should apply the abort-incomplete-multipart-uploads rule when lifecycle is enabled (AWS S3)', async () => {
      await build(true).ensureBucket();

      const lifecycle = commands().find(
        (c) => c instanceof PutBucketLifecycleConfigurationCommand,
      ) as PutBucketLifecycleConfigurationCommand;
      expect(lifecycle).toBeDefined();
      expect(lifecycle.input).toEqual({
        Bucket: 'videos-bucket',
        LifecycleConfiguration: {
          Rules: [
            {
              ID: 'abort-incomplete-multipart-uploads',
              Status: 'Enabled',
              Filter: { Prefix: 'videos/' },
              AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 },
            },
          ],
        },
      });
    });

    it('should skip the lifecycle rule when lifecycle is disabled (MinIO)', async () => {
      await build(false).ensureBucket();

      expect(commands()).toHaveLength(1);
      expect(commands()[0]).toBeInstanceOf(HeadBucketCommand);
    });

    it('should create the bucket when HeadBucket reports it missing', async () => {
      send.mockRejectedValueOnce(notFound());

      await build(false).ensureBucket();

      expect(commands()[1]).toBeInstanceOf(CreateBucketCommand);
    });

    it('should propagate HeadBucket errors other than not-found', async () => {
      send.mockRejectedValueOnce(new Error('connection refused'));

      await expect(build(false).ensureBucket()).rejects.toThrow(
        'connection refused',
      );
    });
  });
});
