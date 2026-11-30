import { Test, TestingModule } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ListPartsCommand, S3Client } from '@aws-sdk/client-s3';
import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import storageConfig from '../config/storage.config';
import uploadConfig from '../config/upload.config';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import {
  TEST_BUCKET,
  createTestS3Client,
  emptyBucket,
  useTestBucket,
} from '../test/storage';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from './entities/video.entity';
import { VideoUploadsService } from './video-uploads.service';
import { VideosModule } from './videos.module';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideoUploadsService (integration — DB + MinIO)', () => {
  let moduleRef: TestingModule;
  let dataSource: DataSource;
  let service: VideoUploadsService;
  let s3: S3Client;
  let user: User;
  let channel: Channel;

  beforeAll(async () => {
    useTestBucket();
    s3 = createTestS3Client();
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [storageConfig, uploadConfig],
        }),
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        VideosModule,
      ],
    }).compile();
    await moduleRef.init();
    dataSource = moduleRef.get(DataSource);
    service = moduleRef.get(VideoUploadsService);
  });

  afterAll(async () => {
    await emptyBucket(s3);
    await moduleRef.close();
    s3.destroy();
  });

  let counter = 0;
  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await emptyBucket(s3);
    user = await dataSource.getRepository(User).save({
      email: `uploader_${++counter}@example.com`,
      password: 'hashed',
    });
    channel = await dataSource.getRepository(Channel).save({
      name: `uploader${counter}`,
      nickname: `uploader${counter}`,
      user_id: user.id,
    });
  });

  it('should persist the draft in the user channel and open the multipart upload in MinIO', async () => {
    const result = await service.initiate(user.id, {
      fileName: 'aula.mp4',
      contentType: 'video/mp4',
      size: 157286400,
    });

    const video = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ id: result.videoId });
    expect(video).toMatchObject({
      public_id: result.publicId,
      channel_id: channel.id,
      title: 'aula',
      original_filename: 'aula.mp4',
      status: VideoStatus.DRAFT,
      mime_type: 'video/mp4',
      size_bytes: 157286400,
      source_key: `videos/${result.videoId}/source`,
      upload_id: result.uploadId,
    });

    const parts = await s3.send(
      new ListPartsCommand({
        Bucket: TEST_BUCKET,
        Key: video.source_key,
        UploadId: result.uploadId,
      }),
    );
    expect(parts.Parts ?? []).toHaveLength(0);
    expect(result.parts).toHaveLength(3);
  });
});
