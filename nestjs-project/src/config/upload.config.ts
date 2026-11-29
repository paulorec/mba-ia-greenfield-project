import { registerAs } from '@nestjs/config';

export default registerAs('upload', () => ({
  maxSizeBytes: Number(process.env.UPLOAD_MAX_SIZE_BYTES || 10737418240),
  partSizeBytes: Number(process.env.UPLOAD_PART_SIZE_BYTES || 67108864),
  urlTtlSeconds: Number(process.env.UPLOAD_URL_TTL_SECONDS || 3600),
  playbackUrlTtlSeconds: Number(process.env.PLAYBACK_URL_TTL_SECONDS || 3600),
}));
