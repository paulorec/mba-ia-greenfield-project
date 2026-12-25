import { Test, TestingModule } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { getQueueToken } from '@nestjs/bullmq';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  HeadObjectCommand,
  ListPartsCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import uploadConfig from '../config/upload.config';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import {
  PROCESS_VIDEO_JOB,
  VIDEO_PROCESSING_QUEUE,
} from '../queue/queue.constants';
import { obliterateQueue, useTestQueuePrefix } from '../test/queue';
import {
  TEST_BUCKET,
  createTestS3Client,
  emptyBucket,
  requestPresigned,
  useTestBucket,
} from '../test/storage';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from './entities/video.entity';
import { VideoUploadsService } from './video-uploads.service';
import { VideosModule } from './videos.module';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideoUploadsService (integration — DB + MinIO + Redis)', () => {
  let moduleRef: TestingModule;
  let dataSource: DataSource;
  let service: VideoUploadsService;
  let s3: S3Client;
  let queue: Queue;
  let user: User;
  let channel: Channel;

  beforeAll(async () => {
    useTestBucket();
    useTestQueuePrefix();
    s3 = createTestS3Client();
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [storageConfig, uploadConfig, queueConfig],
        }),
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        VideosModule,
      ],
    }).compile();
    await moduleRef.init();
    dataSource = moduleRef.get(DataSource);
    service = moduleRef.get(VideoUploadsService);
    queue = moduleRef.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
  });

  afterAll(async () => {
    await emptyBucket(s3);
    await obliterateQueue(queue);
    await moduleRef.close();
    s3.destroy();
  });

  let counter = 0;
  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await emptyBucket(s3);
    await obliterateQueue(queue);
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

  const FILE = Buffer.alloc(1024, 7);

  const initiateAndUpload = async () => {
    const started = await service.initiate(user.id, {
      fileName: 'aula.mp4',
      contentType: 'video/mp4',
      size: FILE.length,
    });
    for (const part of started.parts) {
      const res = await requestPresigned(part.url, {
        method: 'PUT',
        body: FILE,
      });
      expect(res.status).toBe(200);
    }
    return started;
  };

  it('should complete the multipart, move the video to processing and enqueue process-video', async () => {
    const started = await initiateAndUpload();

    const result = await service.complete(user.id, started.videoId);

    expect(result).toEqual({
      videoId: started.videoId,
      publicId: started.publicId,
      status: VideoStatus.PROCESSING,
    });
    const video = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ id: started.videoId });
    expect(video.status).toBe(VideoStatus.PROCESSING);
    expect(video.upload_id).toBeNull();

    const head = await s3.send(
      new HeadObjectCommand({ Bucket: TEST_BUCKET, Key: video.source_key }),
    );
    expect(head.ContentLength).toBe(FILE.length);

    const jobs = await queue.getJobs(['waiting', 'prioritized', 'delayed']);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].name).toBe(PROCESS_VIDEO_JOB);
    expect(jobs[0].id).toBe(started.videoId);
    expect(jobs[0].data).toEqual({ videoId: started.videoId });
  });

  it('should abort the multipart and delete the draft', async () => {
    const started = await service.initiate(user.id, {
      fileName: 'aula.mp4',
      contentType: 'video/mp4',
      size: FILE.length,
    });

    await service.abort(user.id, started.videoId);

    expect(
      await dataSource.getRepository(Video).findOneBy({ id: started.videoId }),
    ).toBeNull();
    await expect(
      s3.send(
        new ListPartsCommand({
          Bucket: TEST_BUCKET,
          Key: `videos/${started.videoId}/source`,
          UploadId: started.uploadId,
        }),
      ),
    ).rejects.toMatchObject({ name: 'NoSuchUpload' });
  });
});
