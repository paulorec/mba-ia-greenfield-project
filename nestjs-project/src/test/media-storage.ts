import { Test, TestingModule } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import storageConfig from '../config/storage.config';
import { MediaModule } from '../media/media.module';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import { useTestBucket } from './storage';

/** Media services + real StorageService on the test bucket, so sources are read via presigned HTTP URLs. */
export async function createMediaTestingModule(): Promise<TestingModule> {
  useTestBucket();
  const moduleRef = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
      StorageModule,
      MediaModule,
    ],
  }).compile();
  await moduleRef.init(); // ensureBucket
  return moduleRef;
}

/** Uploads bytes to the test bucket and returns an internal-endpoint presigned GET URL. */
export async function uploadAndPresign(
  storage: StorageService,
  body: Buffer,
  contentType = 'video/mp4',
): Promise<string> {
  const key = `media-test/${randomUUID()}`;
  await storage.putObject(key, body, contentType);
  return storage.presignGetObject(key, { client: 'internal', ttlSeconds: 300 });
}
