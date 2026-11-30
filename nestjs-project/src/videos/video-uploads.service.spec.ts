import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { QueryFailedError } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import uploadConfig from '../config/upload.config';
import { StorageService } from '../storage/storage.service';
import { Video, VideoStatus } from './entities/video.entity';
import {
  titleFromFileName,
  VideoUploadsService,
} from './video-uploads.service';
import {
  FileTooLargeException,
  UnsupportedMediaTypeException,
} from './videos.exceptions';

const MIB = 1024 * 1024;
const limits = {
  maxSizeBytes: 10737418240,
  partSizeBytes: 64 * MIB,
  urlTtlSeconds: 3600,
  playbackUrlTtlSeconds: 3600,
};

const publicIdCollision = () =>
  new QueryFailedError('INSERT', [], {
    code: '23505',
    detail: 'Key (public_id)=(AAAAAAAAAAA) already exists.',
  } as unknown as Error);

describe('VideoUploadsService', () => {
  let service: VideoUploadsService;
  const repository = {
    create: jest.fn((fields: Partial<Video>) => fields),
    save: jest.fn(),
  };
  const channels = { findByUserId: jest.fn() };
  const storage = {
    createMultipartUpload: jest.fn(),
    abortMultipartUpload: jest.fn(),
    presignUploadParts: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    repository.save.mockImplementation((v: Partial<Video>) =>
      Promise.resolve(v),
    );
    channels.findByUserId.mockResolvedValue({ id: 'channel-1' });
    storage.createMultipartUpload.mockResolvedValue('upload-1');
    storage.presignUploadParts.mockImplementation(
      (_key: string, _uploadId: string, count: number) =>
        Promise.resolve(
          Array.from({ length: count }, (_, i) => ({
            partNumber: i + 1,
            url: `http://localhost:9000/part-${i + 1}`,
          })),
        ),
    );

    const moduleRef = await Test.createTestingModule({
      providers: [
        VideoUploadsService,
        { provide: getRepositoryToken(Video), useValue: repository },
        { provide: ChannelsService, useValue: channels },
        { provide: StorageService, useValue: storage },
        { provide: uploadConfig.KEY, useValue: limits },
      ],
    }).compile();
    service = moduleRef.get(VideoUploadsService);
  });

  const dto = (overrides = {}) => ({
    fileName: 'aula.mp4',
    contentType: 'video/mp4',
    size: 150 * MIB,
    ...overrides,
  });

  describe('initiate', () => {
    it('should reject sizes above the configured maximum', async () => {
      await expect(
        service.initiate('user-1', dto({ size: limits.maxSizeBytes + 1 })),
      ).rejects.toBeInstanceOf(FileTooLargeException);
      expect(storage.createMultipartUpload).not.toHaveBeenCalled();
    });

    it('should reject non-video content types', async () => {
      await expect(
        service.initiate('user-1', dto({ contentType: 'image/png' })),
      ).rejects.toBeInstanceOf(UnsupportedMediaTypeException);
      expect(storage.createMultipartUpload).not.toHaveBeenCalled();
    });

    it('should create the draft in the caller channel with the title derived from the file name', async () => {
      await service.initiate('user-1', dto());

      expect(repository.save).toHaveBeenCalledWith(
        expect.objectContaining({
          channel_id: 'channel-1',
          title: 'aula',
          original_filename: 'aula.mp4',
          status: VideoStatus.DRAFT,
          mime_type: 'video/mp4',
          size_bytes: 150 * MIB,
          upload_id: 'upload-1',
        }),
      );
    });

    it('should use the provided title when present', async () => {
      await service.initiate('user-1', dto({ title: 'Minha aula' }));

      expect(repository.save).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Minha aula' }),
      );
    });

    it('should presign ceil(size / partSize) parts', async () => {
      const result = await service.initiate('user-1', dto());

      expect(result.parts).toHaveLength(3);
      expect(result.partSize).toBe(64 * MIB);
      expect(storage.presignUploadParts).toHaveBeenCalledWith(
        expect.stringMatching(/^videos\/.+\/source$/),
        'upload-1',
        3,
        3600,
      );
    });

    it('should retry with a new public id on a public_id collision', async () => {
      repository.save
        .mockRejectedValueOnce(publicIdCollision())
        .mockImplementationOnce((v: Partial<Video>) => Promise.resolve(v));

      const result = await service.initiate('user-1', dto());

      expect(repository.save).toHaveBeenCalledTimes(2);
      expect(result.publicId).toHaveLength(11);
    });

    it('should abort the multipart upload when saving the draft fails', async () => {
      repository.save.mockRejectedValueOnce(new Error('db down'));

      await expect(service.initiate('user-1', dto())).rejects.toThrow(
        'db down',
      );
      expect(storage.abortMultipartUpload).toHaveBeenCalledWith(
        expect.stringMatching(/^videos\/.+\/source$/),
        'upload-1',
      );
    });
  });

  describe('titleFromFileName', () => {
    it.each([
      ['aula.mp4', 'aula'],
      ['aula.final.mov', 'aula.final'],
      ['semextensao', 'semextensao'],
      ['.oculto', '.oculto'],
    ])('should turn %s into %s', (fileName, expected) => {
      expect(titleFromFileName(fileName)).toBe(expected);
    });
  });
});
