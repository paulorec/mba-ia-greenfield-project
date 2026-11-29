import * as http from 'node:http';
import {
  AbortMultipartUploadCommand,
  DeleteObjectsCommand,
  ListMultipartUploadsCommand,
  ListObjectsV2Command,
  S3Client,
} from '@aws-sdk/client-s3';

/** Bucket used by integration/e2e suites — never the development bucket (phase-03-videos/TD-15). */
export const TEST_BUCKET = 'streamtube-videos-test';

/** Must be called before the Nest testing module is created (config factories read process.env). */
export function useTestBucket(): void {
  process.env.S3_BUCKET = TEST_BUCKET;
}

function internalEndpoint(): string {
  return process.env.S3_ENDPOINT ?? 'http://minio:9000';
}

export function createTestS3Client(): S3Client {
  return new S3Client({
    endpoint: internalEndpoint(),
    region: process.env.S3_REGION ?? 'us-east-1',
    forcePathStyle: true,
    credentials: {
      accessKeyId: process.env.S3_ACCESS_KEY ?? '',
      secretAccessKey: process.env.S3_SECRET_KEY ?? '',
    },
  });
}

/** Removes every object and aborts every in-progress multipart upload in the test bucket. */
export async function emptyBucket(
  client = createTestS3Client(),
): Promise<void> {
  try {
    const uploads = await client.send(
      new ListMultipartUploadsCommand({ Bucket: TEST_BUCKET }),
    );
    for (const upload of uploads.Uploads ?? []) {
      await client.send(
        new AbortMultipartUploadCommand({
          Bucket: TEST_BUCKET,
          Key: upload.Key,
          UploadId: upload.UploadId,
        }),
      );
    }
    const objects = await client.send(
      new ListObjectsV2Command({ Bucket: TEST_BUCKET }),
    );
    const keys = (objects.Contents ?? []).map((o) => ({ Key: o.Key }));
    if (keys.length > 0) {
      await client.send(
        new DeleteObjectsCommand({
          Bucket: TEST_BUCKET,
          Delete: { Objects: keys },
        }),
      );
    }
  } catch (error) {
    if ((error as { name?: string }).name === 'NoSuchBucket') return;
    throw error;
  }
}

export interface PresignedResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

/**
 * Performs a request against a presigned URL from inside the container.
 * URLs signed for the public endpoint (e.g. localhost:9000) are not reachable
 * from the container, so the TCP destination is rewritten to the internal
 * endpoint while the signed `Host` header is preserved — the signature stays valid.
 */
export function requestPresigned(
  url: string,
  options: {
    method?: string;
    body?: Buffer;
    headers?: Record<string, string>;
  } = {},
): Promise<PresignedResponse> {
  const target = new URL(url);
  const internal = new URL(internalEndpoint());
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: internal.hostname,
        port: internal.port || 80,
        method: options.method ?? 'GET',
        path: `${target.pathname}${target.search}`,
        headers: {
          ...options.headers,
          Host: target.host,
          ...(options.body
            ? { 'Content-Length': String(options.body.length) }
            : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}
