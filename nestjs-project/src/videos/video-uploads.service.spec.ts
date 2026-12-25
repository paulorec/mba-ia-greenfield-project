import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { QueryFailedError } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import uploadConfig from '../config/upload.config';
import { VideoProcessingProducer } from '../queue/video-processing.producer';
import { StorageService } from '../storage/storage.service';
import { Video, VideoStatus } from './entities/video.entity';
import {
  titleFromFileName,
  VideoUploadsService,
} from './video-uploads.service';
import {
  FileTooLargeException,
  InvalidVideoStateException,
  UnsupportedMediaTypeException,
  UploadIncompleteException,
  VideoNotFoundException,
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
    findOneBy: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
  };
  const channels = { findByUserId: jest.fn() };
  const storage = {
    createMultipartUpload: jest.fn(),
    abortMultipartUpload: jest.fn(),
    presignUploadParts: jest.fn(),
    listParts: jest.fn(),
    completeMultipartUpload: jest.fn(),
    headObject: jest.fn(),
    deleteObject: jest.fn(),
  };
  const producer = { enqueue: jest.fn() };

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
        { provide: VideoProcessingProducer, useValue: producer },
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

  const draft = (overrides: Partial<Video> = {}): Partial<Video> => ({
    id: 'video-1',
    public_id: 'kq3G7xZr0aQ',
    channel_id: 'channel-1',
    status: VideoStatus.DRAFT,
    size_bytes: 150 * MIB,
    source_key: 'videos/video-1/source',
    upload_id: 'upload-1',
    ...overrides,
  });
  const uploadedParts = [
    { partNumber: 1, etag: '"a"', size: 64 * MIB },
    { partNumber: 2, etag: '"b"', size: 64 * MIB },
    { partNumber: 3, etag: '"c"', size: 22 * MIB },
  ];

  describe('complete', () => {
    beforeEach(() => {
      repository.findOneBy.mockResolvedValue(draft());
      repository.update.mockResolvedValue({ affected: 1 });
      storage.listParts.mockResolvedValue(uploadedParts);
      storage.headObject.mockResolvedValue(150 * MIB);
    });

    it('should look the video up only inside the caller channel', async () => {
      await service.complete('user-1', 'video-1');

      expect(repository.findOneBy).toHaveBeenCalledWith({
        id: 'video-1',
        channel_id: 'channel-1',
      });
    });

    it('should throw VideoNotFoundException when the video is not in the caller channel', async () => {
      repository.findOneBy.mockResolvedValue(null);

      await expect(
        service.complete('user-2', 'video-1'),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
      expect(storage.listParts).not.toHaveBeenCalled();
    });

    it('should throw VideoNotFoundException when the caller has no channel', async () => {
      channels.findByUserId.mockResolvedValue(null);

      await expect(
        service.complete('user-1', 'video-1'),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
      expect(repository.findOneBy).not.toHaveBeenCalled();
    });

    it('should throw InvalidVideoStateException when the video is not a draft', async () => {
      repository.findOneBy.mockResolvedValue(
        draft({ status: VideoStatus.PROCESSING, upload_id: null }),
      );

      await expect(
        service.complete('user-1', 'video-1'),
      ).rejects.toBeInstanceOf(InvalidVideoStateException);
      expect(storage.listParts).not.toHaveBeenCalled();
      expect(producer.enqueue).not.toHaveBeenCalled();
    });

    it('should abort the multipart and delete the draft when no part was uploaded', async () => {
      storage.listParts.mockResolvedValue([]);

      await expect(
        service.complete('user-1', 'video-1'),
      ).rejects.toBeInstanceOf(UploadIncompleteException);
      expect(storage.abortMultipartUpload).toHaveBeenCalledWith(
        'videos/video-1/source',
        'upload-1',
      );
      expect(repository.delete).toHaveBeenCalledWith({ id: 'video-1' });
      expect(storage.completeMultipartUpload).not.toHaveBeenCalled();
      expect(producer.enqueue).not.toHaveBeenCalled();
    });

    it('should delete the object and the draft when the stored size differs from the declared size', async () => {
      storage.headObject.mockResolvedValue(150 * MIB - 1);

      await expect(
        service.complete('user-1', 'video-1'),
      ).rejects.toBeInstanceOf(UploadIncompleteException);
      expect(storage.deleteObject).toHaveBeenCalledWith(
        'videos/video-1/source',
      );
      expect(repository.delete).toHaveBeenCalledWith({ id: 'video-1' });
      expect(repository.update).not.toHaveBeenCalled();
      expect(producer.enqueue).not.toHaveBeenCalled();
    });

    it('should complete the multipart with the listed parts and enqueue only after the conditional update', async () => {
      const result = await service.complete('user-1', 'video-1');

      expect(storage.completeMultipartUpload).toHaveBeenCalledWith(
        'videos/video-1/source',
        'upload-1',
        uploadedParts,
      );
      expect(repository.update).toHaveBeenCalledWith(
        { id: 'video-1', status: VideoStatus.DRAFT },
        { status: VideoStatus.PROCESSING, upload_id: null },
      );
      expect(producer.enqueue).toHaveBeenCalledWith('video-1');
      expect(repository.update.mock.invocationCallOrder[0]).toBeLessThan(
        producer.enqueue.mock.invocationCallOrder[0],
      );
      expect(result).toEqual({
        videoId: 'video-1',
        publicId: 'kq3G7xZr0aQ',
        status: VideoStatus.PROCESSING,
      });
    });

    it('should throw InvalidVideoStateException and not enqueue when the conditional update affects no row', async () => {
      repository.update.mockResolvedValue({ affected: 0 });

      await expect(
        service.complete('user-1', 'video-1'),
      ).rejects.toBeInstanceOf(InvalidVideoStateException);
      expect(producer.enqueue).not.toHaveBeenCalled();
    });
  });

  describe('abort', () => {
    beforeEach(() => {
      repository.findOneBy.mockResolvedValue(draft());
    });

    it('should abort the multipart and delete the draft row', async () => {
      await service.abort('user-1', 'video-1');

      expect(storage.abortMultipartUpload).toHaveBeenCalledWith(
        'videos/video-1/source',
        'upload-1',
      );
      expect(repository.delete).toHaveBeenCalledWith({
        id: 'video-1',
        status: VideoStatus.DRAFT,
      });
    });

    it('should throw VideoNotFoundException when the video is not in the caller channel', async () => {
      repository.findOneBy.mockResolvedValue(null);

      await expect(service.abort('user-2', 'video-1')).rejects.toBeInstanceOf(
        VideoNotFoundException,
      );
      expect(storage.abortMultipartUpload).not.toHaveBeenCalled();
    });

    it('should throw InvalidVideoStateException when the video is not a draft', async () => {
      repository.findOneBy.mockResolvedValue(
        draft({ status: VideoStatus.PROCESSING, upload_id: null }),
      );

      await expect(service.abort('user-1', 'video-1')).rejects.toBeInstanceOf(
        InvalidVideoStateException,
      );
      expect(storage.abortMultipartUpload).not.toHaveBeenCalled();
      expect(repository.delete).not.toHaveBeenCalled();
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
