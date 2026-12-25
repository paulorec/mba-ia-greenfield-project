import { DataSource, QueryFailedError, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { generatePublicId } from '../public-id.util';
import { Video, VideoStatus } from './video.entity';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let channel: Channel;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  let counter = 0;
  beforeEach(async () => {
    await cleanAllTables(dataSource);
    const user = await dataSource.getRepository(User).save({
      email: `video_owner_${++counter}@example.com`,
      password: 'hashed',
    });
    channel = await dataSource.getRepository(Channel).save({
      name: `owner${counter}`,
      nickname: `owner${counter}`,
      user_id: user.id,
    });
  });

  function buildVideo(overrides: Partial<Video> = {}): Video {
    return videoRepository.create({
      public_id: generatePublicId(),
      channel_id: channel.id,
      title: 'aula',
      original_filename: 'aula.mp4',
      mime_type: 'video/mp4',
      size_bytes: 1024,
      source_key: 'videos/placeholder/source',
      ...overrides,
    });
  }

  it('should default status to draft and set timestamps', async () => {
    const saved = await videoRepository.save(buildVideo());
    const found = await videoRepository.findOneByOrFail({ id: saved.id });

    expect(found.status).toBe(VideoStatus.DRAFT);
    expect(found.created_at).toBeInstanceOf(Date);
    expect(found.updated_at).toBeInstanceOf(Date);
    expect(found.upload_id).toBeNull();
    expect(found.thumbnail_key).toBeNull();
    expect(found.metadata).toBeNull();
  });

  it('should reject a status outside the video_status enum', async () => {
    const saved = await videoRepository.save(buildVideo());

    await expect(
      dataSource.query(
        `UPDATE "videos" SET "status" = 'published' WHERE "id" = $1`,
        [saved.id],
      ),
    ).rejects.toThrow(QueryFailedError);
  });

  it('should enforce a unique public_id', async () => {
    await videoRepository.save(buildVideo({ public_id: 'AAAAAAAAAAA' }));

    await expect(
      videoRepository.save(buildVideo({ public_id: 'AAAAAAAAAAA' })),
    ).rejects.toThrow(QueryFailedError);
  });

  it('should delete the videos of a channel when the channel is deleted', async () => {
    const saved = await videoRepository.save(buildVideo());

    await dataSource.query(`DELETE FROM "channels" WHERE "id" = $1`, [
      channel.id,
    ]);

    expect(await videoRepository.findOneBy({ id: saved.id })).toBeNull();
  });

  it('should read a 10 GiB size_bytes back as a number', async () => {
    const saved = await videoRepository.save(
      buildVideo({ size_bytes: 10737418240 }),
    );
    const found = await videoRepository.findOneByOrFail({ id: saved.id });

    expect(found.size_bytes).toBe(10737418240);
  });

  it('should read duration_seconds and metadata back with their types', async () => {
    const saved = await videoRepository.save(
      buildVideo({
        duration_seconds: 3.025,
        metadata: { format: { format_name: 'mov,mp4' }, streams: [] },
      }),
    );
    const found = await videoRepository.findOneByOrFail({ id: saved.id });

    expect(found.duration_seconds).toBe(3.025);
    expect(found.metadata).toEqual({
      format: { format_name: 'mov,mp4' },
      streams: [],
    });
  });
});
