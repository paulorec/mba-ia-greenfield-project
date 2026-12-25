import { Test, TestingModule } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { ChannelsService } from '../channels/channels.service';
import { Channel } from '../channels/entities/channel.entity';
import storageConfig from '../config/storage.config';
import uploadConfig from '../config/upload.config';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import {
  createTestS3Client,
  emptyBucket,
  requestPresigned,
  useTestBucket,
} from '../test/storage';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from './entities/video.entity';
import { VideoNotFoundException } from './videos.exceptions';
import { VideosService } from './videos.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideosService (integration — DB + MinIO)', () => {
  let moduleRef: TestingModule;
  let dataSource: DataSource;
  let service: VideosService;
  let counter = 0;
  const s3 = createTestS3Client();

  beforeAll(async () => {
    useTestBucket();
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [uploadConfig, storageConfig],
        }),
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        TypeOrmModule.forFeature([Video]),
        StorageModule,
      ],
      providers: [VideosService, ChannelsService],
    }).compile();
    await moduleRef.init(); // ensureBucket
    dataSource = moduleRef.get(DataSource);
    service = moduleRef.get(VideosService);
  });

  afterAll(async () => {
    await emptyBucket(s3);
    s3.destroy();
    await moduleRef.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await emptyBucket(s3);
  });

  const createOwner = async () => {
    const n = ++counter;
    const user = await dataSource.getRepository(User).save({
      email: `owner_${n}@example.com`,
      password: 'hashed',
    });
    const channel = await dataSource.getRepository(Channel).save({
      name: `owner${n}`,
      nickname: `owner${n}`,
      user_id: user.id,
    });
    return { user, channel };
  };

  const createVideo = (
    channelId: string,
    publicId: string,
    extra: Partial<Video> = {},
  ) => {
    const id = randomUUID();
    return dataSource.getRepository(Video).save({
      id,
      public_id: publicId,
      channel_id: channelId,
      title: 'aula',
      original_filename: 'aula.mp4',
      status: VideoStatus.PROCESSING,
      mime_type: 'video/mp4',
      size_bytes: 1024,
      source_key: `videos/${id}/source`,
      ...extra,
    });
  };

  it("should find a video by public_id inside the caller's channel", async () => {
    const { user, channel } = await createOwner();
    const video = await createVideo(channel.id, 'ownerVideo1');

    const found = await service.findOwnedByPublicId(user.id, 'ownerVideo1');

    expect(found.id).toBe(video.id);
    expect(found.channel_id).toBe(channel.id);
  });

  it("should throw VideoNotFoundException for another channel's video", async () => {
    const owner = await createOwner();
    const other = await createOwner();
    await createVideo(owner.channel.id, 'ownerVideo2');

    await expect(
      service.findOwnedByPublicId(other.user.id, 'ownerVideo2'),
    ).rejects.toBeInstanceOf(VideoNotFoundException);
  });

  it('should throw VideoNotFoundException for a public_id that does not exist', async () => {
    const { user } = await createOwner();

    await expect(
      service.findOwnedByPublicId(user.id, 'AAAAAAAAAAA'),
    ).rejects.toBeInstanceOf(VideoNotFoundException);
  });

  describe('getPlaybackUrl', () => {
    const FILE = Buffer.from(Array.from({ length: 8192 }, (_, i) => i % 251));

    const readyVideoWithSource = async () => {
      const { user, channel } = await createOwner();
      const video = await createVideo(channel.id, 'readyVideo1', {
        status: VideoStatus.READY,
        size_bytes: FILE.length,
        original_filename: 'aula.mp4',
      });
      await moduleRef
        .get(StorageService)
        .putObject(video.source_key, FILE, 'video/mp4');
      return { user, video };
    };

    it('should return a stream URL that MinIO serves with 206 for a Range request', async () => {
      const { user } = await readyVideoWithSource();

      const url = await service.getPlaybackUrl(
        user.id,
        'readyVideo1',
        'stream',
      );
      const res = await requestPresigned(url, {
        headers: { Range: 'bytes=0-1023' },
      });

      expect(res.status).toBe(206);
      expect(res.headers['content-range']).toBe(`bytes 0-1023/${FILE.length}`);
      expect(res.headers['content-type']).toBe('video/mp4');
      expect(res.body.equals(FILE.subarray(0, 1024))).toBe(true);
    });

    it('should return a download URL served with Content-Disposition: attachment', async () => {
      const { user } = await readyVideoWithSource();

      const url = await service.getPlaybackUrl(
        user.id,
        'readyVideo1',
        'download',
      );
      const res = await requestPresigned(url);

      expect(res.status).toBe(200);
      expect(res.headers['content-disposition']).toBe(
        'attachment; filename="aula.mp4"',
      );
      expect(res.body.equals(FILE)).toBe(true);
    });
  });
});
