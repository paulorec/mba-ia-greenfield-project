import { TestingModule } from '@nestjs/testing';
import { StorageService } from '../storage/storage.service';
import {
  createMediaTestingModule,
  uploadAndPresign,
} from '../test/media-storage';
import { createTestS3Client, emptyBucket } from '../test/storage';
import { createVideoFixture } from '../test/video-fixture';
import { MediaProbeService } from './media-probe.service';
import { thumbnailSeekSeconds, ThumbnailService } from './thumbnail.service';

const JPEG_MAGIC = Buffer.from([0xff, 0xd8]);

describe('ThumbnailService (integration — ffmpeg + MinIO)', () => {
  let moduleRef: TestingModule;
  let thumbnails: ThumbnailService;
  let probe: MediaProbeService;
  let storage: StorageService;
  const s3 = createTestS3Client();

  beforeAll(async () => {
    moduleRef = await createMediaTestingModule();
    thumbnails = moduleRef.get(ThumbnailService);
    probe = moduleRef.get(MediaProbeService);
    storage = moduleRef.get(StorageService);
  });

  afterAll(async () => {
    await emptyBucket(s3);
    s3.destroy();
    await moduleRef.close();
  });

  /** Uploads a JPEG and reads its width back with ffprobe. */
  const jpegWidth = async (jpeg: Buffer) =>
    (await probe.probe(await uploadAndPresign(storage, jpeg, 'image/jpeg')))
      .width;

  it('should return a JPEG frame scaled down to at most 1280px wide', async () => {
    const fixture = await createVideoFixture({ width: 1920, height: 1080 });
    const url = await uploadAndPresign(storage, fixture);

    const jpeg = await thumbnails.extractFrame(url, 3);

    expect(jpeg.subarray(0, 2)).toEqual(JPEG_MAGIC);
    expect(await jpegWidth(jpeg)).toBe(1280);
  }, 60_000);

  it('should keep the original width when the video is narrower than 1280px', async () => {
    const url = await uploadAndPresign(storage, await createVideoFixture());

    const jpeg = await thumbnails.extractFrame(url, 3);

    expect(jpeg.subarray(0, 2)).toEqual(JPEG_MAGIC);
    expect(await jpegWidth(jpeg)).toBe(640);
  }, 60_000);

  it('should seek to 0 and still return a frame for a 0.5 s clip', async () => {
    const url = await uploadAndPresign(
      storage,
      await createVideoFixture({ durationSeconds: 0.5 }),
    );

    expect(thumbnailSeekSeconds(0.5)).toBe(0);
    const jpeg = await thumbnails.extractFrame(url, 0.5);

    expect(jpeg.subarray(0, 2)).toEqual(JPEG_MAGIC);
  }, 60_000);

  it('should seek 10% into the video, never past its end', () => {
    expect(thumbnailSeekSeconds(3)).toBeCloseTo(0.3);
    expect(thumbnailSeekSeconds(600)).toBe(60);
    expect(thumbnailSeekSeconds(null)).toBe(0);
  });
});
