import { Video, VideoStatus } from '../entities/video.entity';
import { toVideoResponse } from './video-response.dto';

const baseVideo = (overrides: Partial<Video> = {}): Video =>
  ({
    id: '7b0c3f1e-2d4a-4c5b-9e8f-1a2b3c4d5e6f',
    public_id: 'kq3G7xZr0aQ',
    title: 'aula',
    original_filename: 'aula.mp4',
    status: VideoStatus.PROCESSING,
    mime_type: 'video/mp4',
    size_bytes: 157286400,
    duration_seconds: null,
    width: null,
    height: null,
    video_codec: null,
    audio_codec: null,
    failure_reason: null,
    thumbnail_key: null,
    created_at: new Date('2026-12-25T10:00:00.000Z'),
    processed_at: null,
    ...overrides,
  }) as Video;

describe('toVideoResponse', () => {
  const presign = jest.fn((key: string) =>
    Promise.resolve(`http://localhost:9000/streamtube-videos/${key}?sig=1`),
  );

  beforeEach(() => presign.mockClear());

  it('should return a null thumbnailUrl without presigning when there is no thumbnail_key', async () => {
    const response = await toVideoResponse(baseVideo(), presign);

    expect(response.thumbnailUrl).toBeNull();
    expect(presign).not.toHaveBeenCalled();
  });

  it('should keep null metadata fields as null (not undefined or omitted)', async () => {
    const response = await toVideoResponse(baseVideo(), presign);

    expect(response).toMatchObject({
      durationSeconds: null,
      width: null,
      height: null,
      videoCodec: null,
      audioCodec: null,
      failureReason: null,
      processedAt: null,
    });
    expect(Object.keys(response)).toEqual(
      expect.arrayContaining([
        'durationSeconds',
        'width',
        'height',
        'videoCodec',
        'audioCodec',
        'failureReason',
        'thumbnailUrl',
        'processedAt',
      ]),
    );
  });

  it('should presign the thumbnail and serialize dates as ISO-8601 for a ready video', async () => {
    const response = await toVideoResponse(
      baseVideo({
        status: VideoStatus.READY,
        duration_seconds: 3.003,
        width: 640,
        height: 360,
        video_codec: 'h264',
        audio_codec: 'aac',
        thumbnail_key: 'videos/x/thumbnail.jpg',
        processed_at: new Date('2026-12-25T10:05:00.000Z'),
      }),
      presign,
    );

    expect(presign).toHaveBeenCalledWith('videos/x/thumbnail.jpg');
    expect(response).toMatchObject({
      videoId: '7b0c3f1e-2d4a-4c5b-9e8f-1a2b3c4d5e6f',
      publicId: 'kq3G7xZr0aQ',
      originalFilename: 'aula.mp4',
      status: 'ready',
      mimeType: 'video/mp4',
      sizeBytes: 157286400,
      durationSeconds: 3.003,
      thumbnailUrl:
        'http://localhost:9000/streamtube-videos/videos/x/thumbnail.jpg?sig=1',
      createdAt: '2026-12-25T10:00:00.000Z',
      processedAt: '2026-12-25T10:05:00.000Z',
    });
  });
});
