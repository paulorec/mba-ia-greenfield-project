import { sourceKey, thumbnailKey } from './storage-keys';

describe('storage-keys', () => {
  const videoId = '3f2b9a5e-1c4d-4e8f-9a7b-2c1d0e9f8a7b';

  it('should build the source key under the video prefix', () => {
    expect(sourceKey(videoId)).toBe(`videos/${videoId}/source`);
  });

  it('should build the thumbnail key under the video prefix', () => {
    expect(thumbnailKey(videoId)).toBe(`videos/${videoId}/thumbnail.jpg`);
  });
});
