import { envValidationSchema } from './env.validation';
import queueConfig from './queue.config';
import uploadConfig from './upload.config';

const requiredEnv = {
  DB_USERNAME: 'user',
  DB_PASSWORD: 'pass',
  DB_NAME: 'db',
  JWT_SECRET: 'secret',
  JWT_REFRESH_SECRET: 'refresh-secret',
  S3_ACCESS_KEY: 'access',
  S3_SECRET_KEY: 'secret',
};

const validate = (env: Record<string, string>) =>
  envValidationSchema.validate(
    { ...requiredEnv, ...env },
    { allowUnknown: true, abortEarly: false },
  );

describe('envValidationSchema — SWAGGER_ENABLED', () => {
  it('should reject SWAGGER_ENABLED with an invalid value', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'invalid' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('SWAGGER_ENABLED');
  });

  it('should accept SWAGGER_ENABLED=true', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'true' });
    expect(error).toBeUndefined();
  });

  it('should accept SWAGGER_ENABLED=false', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'false' });
    expect(error).toBeUndefined();
  });

  it('should apply default false when SWAGGER_ENABLED is not set', () => {
    const { value, error } = validate({});
    expect(error).toBeUndefined();
    expect(value.SWAGGER_ENABLED).toBe('false');
  });
});

describe('envValidationSchema — storage, queue and upload keys', () => {
  it('should reject a missing S3_ACCESS_KEY', () => {
    const { error } = envValidationSchema.validate(
      { ...requiredEnv, S3_ACCESS_KEY: undefined },
      { allowUnknown: true, abortEarly: false },
    );
    expect(error).toBeDefined();
    expect(error!.message).toContain('S3_ACCESS_KEY');
  });

  it('should reject a missing S3_SECRET_KEY', () => {
    const { error } = envValidationSchema.validate(
      { ...requiredEnv, S3_SECRET_KEY: undefined },
      { allowUnknown: true, abortEarly: false },
    );
    expect(error).toBeDefined();
    expect(error!.message).toContain('S3_SECRET_KEY');
  });

  it('should reject UPLOAD_PART_SIZE_BYTES below the 5 MiB S3 minimum part size', () => {
    const { error } = validate({
      UPLOAD_PART_SIZE_BYTES: String(5 * 1024 * 1024 - 1),
    });
    expect(error).toBeDefined();
    expect(error!.message).toContain('UPLOAD_PART_SIZE_BYTES');
  });

  it('should accept UPLOAD_PART_SIZE_BYTES exactly at 5 MiB', () => {
    const { error } = validate({
      UPLOAD_PART_SIZE_BYTES: String(5 * 1024 * 1024),
    });
    expect(error).toBeUndefined();
  });

  it('should apply the documented defaults when optional keys are absent', () => {
    const { value, error } = validate({});
    expect(error).toBeUndefined();
    expect(value.S3_ENDPOINT).toBe('http://minio:9000');
    expect(value.S3_BUCKET).toBe('streamtube-videos');
    expect(value.REDIS_HOST).toBe('redis');
    expect(value.REDIS_PORT).toBe(6379);
    expect(value.QUEUE_PREFIX).toBe('bull');
    expect(value.UPLOAD_MAX_SIZE_BYTES).toBe(10737418240);
    expect(value.UPLOAD_PART_SIZE_BYTES).toBe(67108864);
    expect(value.UPLOAD_URL_TTL_SECONDS).toBe(3600);
    expect(value.PLAYBACK_URL_TTL_SECONDS).toBe(3600);
  });
});

describe('config namespaces — defaults', () => {
  const keys = [
    'REDIS_HOST',
    'REDIS_PORT',
    'QUEUE_PREFIX',
    'UPLOAD_MAX_SIZE_BYTES',
    'UPLOAD_PART_SIZE_BYTES',
    'UPLOAD_URL_TTL_SECONDS',
    'PLAYBACK_URL_TTL_SECONDS',
  ];
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of keys) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  it('should resolve queue defaults', () => {
    expect(queueConfig()).toEqual({
      redisHost: 'redis',
      redisPort: 6379,
      prefix: 'bull',
    });
  });

  it('should resolve upload defaults', () => {
    expect(uploadConfig()).toEqual({
      maxSizeBytes: 10737418240,
      partSizeBytes: 67108864,
      urlTtlSeconds: 3600,
      playbackUrlTtlSeconds: 3600,
    });
  });
});
