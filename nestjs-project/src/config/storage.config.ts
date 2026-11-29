import { registerAs } from '@nestjs/config';

export default registerAs('storage', () => ({
  endpoint: process.env.S3_ENDPOINT || 'http://minio:9000',
  publicEndpoint: process.env.S3_PUBLIC_ENDPOINT || 'http://localhost:9000',
  region: process.env.S3_REGION || 'us-east-1',
  accessKey: process.env.S3_ACCESS_KEY ?? '',
  secretKey: process.env.S3_SECRET_KEY ?? '',
  bucket: process.env.S3_BUCKET || 'streamtube-videos',
  // AWS S3 accepts the AbortIncompleteMultipartUpload-only lifecycle rule (TD-12);
  // MinIO rejects it and cleans stale multipart uploads natively instead.
  applyLifecycle: (process.env.S3_APPLY_LIFECYCLE ?? 'true') === 'true',
}));
