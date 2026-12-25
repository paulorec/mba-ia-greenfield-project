import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ChannelsService } from '../channels/channels.service';
import uploadConfig from '../config/upload.config';
import { StorageService } from '../storage/storage.service';
import { Video, VideoStatus } from './entities/video.entity';
import {
  VideoNotFoundException,
  VideoNotReadyException,
} from './videos.exceptions';
import { attachmentDisposition, VideosService } from './videos.service';

const limits = {
  maxSizeBytes: 10737418240,
  partSizeBytes: 67108864,
  urlTtlSeconds: 3600,
  playbackUrlTtlSeconds: 1800,
};

describe('VideosService', () => {
  let service: VideosService;
  const repository = { findOneBy: jest.fn() };
  const channels = { findByUserId: jest.fn() };
  const storage = { presignGetObject: jest.fn() };

  const video = (overrides: Partial<Video> = {}): Partial<Video> => ({
    id: 'video-1',
    public_id: 'kq3G7xZr0aQ',
    channel_id: 'channel-1',
    status: VideoStatus.READY,
    mime_type: 'video/mp4',
    original_filename: 'aula.mp4',
    source_key: 'videos/video-1/source',
    ...overrides,
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    channels.findByUserId.mockResolvedValue({ id: 'channel-1' });
    repository.findOneBy.mockResolvedValue(video());
    storage.presignGetObject.mockResolvedValue('http://localhost:9000/signed');

    const moduleRef = await Test.createTestingModule({
      providers: [
        VideosService,
        { provide: getRepositoryToken(Video), useValue: repository },
        { provide: ChannelsService, useValue: channels },
        { provide: StorageService, useValue: storage },
        { provide: uploadConfig.KEY, useValue: limits },
      ],
    }).compile();
    service = moduleRef.get(VideosService);
  });

  describe('owner-scoped lookups', () => {
    it('should look a video up by id only inside the caller channel', async () => {
      const found = await service.findOwnedById('user-1', 'video-1');

      expect(found).toEqual(video());
      expect(channels.findByUserId).toHaveBeenCalledWith('user-1');
      expect(repository.findOneBy).toHaveBeenCalledWith({
        id: 'video-1',
        channel_id: 'channel-1',
      });
    });

    it('should look a video up by public id only inside the caller channel', async () => {
      await service.findOwnedByPublicId('user-1', 'kq3G7xZr0aQ');

      expect(repository.findOneBy).toHaveBeenCalledWith({
        public_id: 'kq3G7xZr0aQ',
        channel_id: 'channel-1',
      });
    });

    it('should throw VideoNotFoundException when the video is not in the caller channel', async () => {
      repository.findOneBy.mockResolvedValue(null);

      await expect(
        service.findOwnedById('user-2', 'video-1'),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });

    it('should throw VideoNotFoundException without querying videos when the caller has no channel', async () => {
      channels.findByUserId.mockResolvedValue(null);

      await expect(
        service.findOwnedById('user-1', 'video-1'),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
      expect(repository.findOneBy).not.toHaveBeenCalled();
    });
  });

  describe('getPlaybackUrl', () => {
    it('should presign an inline stream URL on the public endpoint without Content-Disposition', async () => {
      const url = await service.getPlaybackUrl(
        'user-1',
        'kq3G7xZr0aQ',
        'stream',
      );

      expect(url).toBe('http://localhost:9000/signed');
      expect(storage.presignGetObject).toHaveBeenCalledWith(
        'videos/video-1/source',
        {
          client: 'public',
          ttlSeconds: 1800,
          contentType: 'video/mp4',
          contentDisposition: undefined,
        },
      );
    });

    it('should add an attachment Content-Disposition only in download mode', async () => {
      await service.getPlaybackUrl('user-1', 'kq3G7xZr0aQ', 'download');

      expect(storage.presignGetObject).toHaveBeenCalledWith(
        'videos/video-1/source',
        expect.objectContaining({
          client: 'public',
          contentDisposition: 'attachment; filename="aula.mp4"',
        }),
      );
    });

    it.each([VideoStatus.DRAFT, VideoStatus.PROCESSING, VideoStatus.FAILED])(
      'should throw VideoNotReadyException for a %s video',
      async (status) => {
        repository.findOneBy.mockResolvedValue(video({ status }));

        await expect(
          service.getPlaybackUrl('user-1', 'kq3G7xZr0aQ', 'stream'),
        ).rejects.toBeInstanceOf(VideoNotReadyException);
        expect(storage.presignGetObject).not.toHaveBeenCalled();
      },
    );

    it('should throw VideoNotFoundException for a non-owner', async () => {
      repository.findOneBy.mockResolvedValue(null);

      await expect(
        service.getPlaybackUrl('user-2', 'kq3G7xZr0aQ', 'download'),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
      expect(repository.findOneBy).toHaveBeenCalledWith({
        public_id: 'kq3G7xZr0aQ',
        channel_id: 'channel-1',
      });
      expect(storage.presignGetObject).not.toHaveBeenCalled();
    });
  });

  describe('attachmentDisposition', () => {
    it('should keep a plain ASCII name as a quoted filename only', () => {
      expect(attachmentDisposition('aula.mp4')).toBe(
        'attachment; filename="aula.mp4"',
      );
    });

    it('should add an RFC 6266 filename* for non-ASCII names with an ASCII fallback', () => {
      expect(attachmentDisposition('aula de física.mp4')).toBe(
        `attachment; filename="aula de f_sica.mp4"; filename*=UTF-8''aula%20de%20f%C3%ADsica.mp4`,
      );
    });

    it('should neutralise quotes and backslashes in the quoted filename', () => {
      const value = attachmentDisposition('a"b\\c.mp4');

      expect(value.startsWith('attachment; filename="a_b_c.mp4"')).toBe(true);
      expect(value).toContain(`filename*=UTF-8''a%22b%5Cc.mp4`);
    });
  });
});
