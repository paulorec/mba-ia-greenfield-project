import { TestingModule } from '@nestjs/testing';
import { StorageService } from '../storage/storage.service';
import {
  createMediaTestingModule,
  uploadAndPresign,
} from '../test/media-storage';
import { createTestS3Client, emptyBucket } from '../test/storage';
import { createVideoFixture } from '../test/video-fixture';
import { MediaProbeService } from './media-probe.service';
import { MediaSourceUnreadableError } from './media.errors';

describe('MediaProbeService (integration — ffprobe + MinIO)', () => {
  let moduleRef: TestingModule;
  let probe: MediaProbeService;
  let storage: StorageService;
  let fixture: Buffer;
  const s3 = createTestS3Client();

  beforeAll(async () => {
    moduleRef = await createMediaTestingModule();
    probe = moduleRef.get(MediaProbeService);
    storage = moduleRef.get(StorageService);
    fixture = await createVideoFixture();
  }, 60_000);

  afterAll(async () => {
    await emptyBucket(s3);
    s3.destroy();
    await moduleRef.close();
  });

  it('should read duration, dimensions and codecs of the fixture through a presigned URL', async () => {
    const url = await uploadAndPresign(storage, fixture);

    const result = await probe.probe(url);

    expect(result.durationSeconds).toBeGreaterThanOrEqual(2.9);
    expect(result.durationSeconds).toBeLessThanOrEqual(3.1);
    expect(result).toMatchObject({
      width: 640,
      height: 360,
      videoCodec: 'h264',
      audioCodec: 'aac',
      sizeBytes: fixture.length,
    });
    expect(result.metadata.format).toEqual(
      expect.objectContaining({ format_name: expect.any(String) }),
    );
    expect(result.metadata.streams.map((s) => s.codec_type)).toEqual(
      expect.arrayContaining(['video', 'audio']),
    );
  }, 30_000);

  it('should reject a text file disguised as .mp4 with MediaSourceUnreadableError', async () => {
    const url = await uploadAndPresign(
      storage,
      Buffer.from('this is not a video, just text pretending to be one\n'),
    );

    await expect(probe.probe(url)).rejects.toBeInstanceOf(
      MediaSourceUnreadableError,
    );
  }, 30_000);
});
