import { Test, TestingModule } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { ChannelsService } from '../channels/channels.service';
import { Channel } from '../channels/entities/channel.entity';
import uploadConfig from '../config/upload.config';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from './entities/video.entity';
import { VideoNotFoundException } from './videos.exceptions';
import { VideosService } from './videos.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideosService (integration — DB)', () => {
  let moduleRef: TestingModule;
  let dataSource: DataSource;
  let service: VideosService;
  let counter = 0;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [uploadConfig] }),
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        TypeOrmModule.forFeature([Video]),
      ],
      providers: [
        VideosService,
        ChannelsService,
        // Not exercised by findOwnedByPublicId (no storage I/O in this suite).
        { provide: StorageService, useValue: {} },
      ],
    }).compile();
    dataSource = moduleRef.get(DataSource);
    service = moduleRef.get(VideosService);
  });

  afterAll(async () => {
    await moduleRef.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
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

  const createVideo = (channelId: string, publicId: string) => {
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
});
