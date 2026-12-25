> Part of the `testing-guide-nestjs-project` skill (see `../SKILL.md`).

# External System Strategies

How each external system is handled in tests. These strategies were confirmed with the team.

---

## PostgreSQL — Real (Docker)

**Strategy:** Real database via the Docker `db` service (already in `compose.yaml`).

**Connection config for tests:**
```typescript
{
  type: 'postgres',
  host: process.env.DB_HOST ?? 'localhost',
  port: Number(process.env.DB_PORT ?? 5432),
  username: process.env.DB_USERNAME ?? 'streamtube',
  password: process.env.DB_PASSWORD ?? 'streamtube',
  database: process.env.DB_DATABASE ?? 'streamtube',
  synchronize: true, // auto-create tables in test setup
}
```

**Test isolation:**
- Use `dataSource.query('DELETE FROM "table_name"')` to clean tables between tests
- Do NOT use `repository.delete({})` — throws `Empty criteria(s) are not allowed`
- Alternative: `repository.clear()` (truncates the table)
- For complex foreign key chains, delete in reverse dependency order or use `TRUNCATE ... CASCADE`
- Use `beforeEach` for cleanup to ensure each test starts with a clean state

**Entity setup:**
- Use `synchronize: true` in test DataSource to auto-create tables from entities
- For integration tests, import only the entities needed by the test — not all entities
- For E2E tests, import `AppModule` which includes all entities via their domain modules

---

## Object Storage — Real (Docker MinIO)

**Strategy:** Real S3-compatible storage via the Compose `minio` service, accessed through `StorageService` (`@aws-sdk/client-s3`). No local-filesystem adapter and no S3 mocks in integration/e2e tests (phase-03-videos/TD-15).

**Test isolation (helpers in `src/test/storage.ts`):**
- `useTestBucket()` — sets `S3_BUCKET=streamtube-videos-test`. Call it **before** `Test.createTestingModule()` (config factories read `process.env` at module creation). Never touch the development bucket.
- `await moduleRef.init()` — runs `StorageService.onModuleInit` → `ensureBucket()` (creates the test bucket if missing).
- `emptyBucket(s3)` — aborts in-progress multipart uploads and deletes every object in the test bucket; call it in `beforeEach` and `afterAll`.
- `createTestS3Client()` — raw S3 client (internal endpoint) for assertions such as `HeadObjectCommand` / `ListPartsCommand`; `s3.destroy()` in `afterAll`.
- `requestPresigned(url, { method, body, headers })` — performs a request against a presigned URL from inside the container: URLs signed for the public endpoint (`localhost:9000`) are not reachable from the container, so the TCP destination is rewritten to `minio:9000` while the signed `Host` header is kept (signature stays valid).

**Setup pattern:**
```typescript
beforeAll(async () => {
  useTestBucket();
  s3 = createTestS3Client();
  moduleRef = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
      StorageModule,
    ],
  }).compile();
  await moduleRef.init(); // ensureBucket
});

beforeEach(() => emptyBucket(s3));
afterAll(async () => {
  await emptyBucket(s3);
  s3.destroy();
  await moduleRef.close();
});
```

**What to assert:** objects at the expected keys (`HeadObject` size / content type), multipart state (`ListParts` → `NoSuchUpload` after an abort), and that presigned URLs really work (`PUT` a part, `Range` → `206`, `Content-Disposition` on download) via `requestPresigned`.

**Media fixtures:** generate videos at test time with `createVideoFixture()` (`src/test/video-fixture.ts`, ffmpeg lavfi sources; `videoBitrate` for multi-part sizes) — never commit binary fixtures.

**Unit specs (`*.spec.ts`):** no MinIO — mock `StorageService` with `useValue`. MinIO-only gaps (e.g. the AWS lifecycle branch MinIO rejects) are covered with unit tests over a mocked S3 client.

---

## Message Queue — Real (Docker Redis + BullMQ)

**Strategy:** Real BullMQ queue on the Compose `redis` service, registered by `QueueModule` (`BullModule.forRootAsync` + `registerQueue({ name: 'video-processing' })`).

**Test isolation (helpers in `src/test/queue.ts`):**
- `useTestQueuePrefix()` — sets `QUEUE_PREFIX=bull-test`. Call it **before** creating the testing module. The `video-worker` container consumes the development prefix (`bull`), so it never picks up test jobs.
- `obliterateQueue(queue)` — removes the queue and all its jobs; refuses to run on any prefix other than `bull-test`. Call it in `beforeEach` and `afterAll`.
- Get the queue with `moduleRef.get<Queue>(getQueueToken('video-processing'))`.

**Producer tests:** assert the enqueued job — `await queue.getJobs(['waiting', 'prioritized', 'delayed'])` → name `process-video`, `data` = `{ videoId }`, `id` = `videoId` (de-duplication).

**Consumer tests:** run the worker **in-process** — add `VideoProcessingConsumer` to the testing module (or `NestFactory.createApplicationContext(WorkerModule)` in e2e) and `await moduleRef.init()` to register the BullMQ worker; enqueue a job and poll the DB (or `GET /videos/:publicId`) until the status settles. For retry scenarios, enqueue directly with the same job contract and a short `fixed` backoff to keep the suite fast.

**Unit specs (`*.spec.ts`):** no Redis — override the queue provider: `.overrideProvider(getQueueToken('video-processing')).useValue({ add: jest.fn() })` (module compile tests) or mock `VideoProcessingProducer`.

---

## Email — Mailpit (Real SMTP Capture)

**Strategy:** Mailpit — a local SMTP server that captures all emails for inspection via its API. No emails are actually delivered.

**Setup:**
- Add Mailpit to `compose.yaml`:
```yaml
mailpit:
  image: axllent/mailpit
  ports:
    - "1025:1025"   # SMTP
    - "8025:8025"   # Web UI / API
```

**NestJS configuration:**
```typescript
// In mail module or config
{
  transport: {
    host: process.env.SMTP_HOST ?? 'localhost',
    port: Number(process.env.SMTP_PORT ?? 1025),
  },
}
```

**Integration test:**
```typescript
describe('MailService (integration)', () => {
  beforeEach(async () => {
    // Clear all captured emails via Mailpit API
    await fetch('http://localhost:8025/api/v1/messages', { method: 'DELETE' });
  });

  it('should send confirmation email', async () => {
    await mailService.sendConfirmation('user@test.com', 'token-123');

    // Query Mailpit API for captured emails
    const response = await fetch('http://localhost:8025/api/v1/messages');
    const data = await response.json();

    expect(data.messages).toHaveLength(1);
    expect(data.messages[0].To[0].Address).toBe('user@test.com');
    expect(data.messages[0].Subject).toContain('confirm');
  });
});
```

**Key points:**
- Mailpit captures ALL emails — no mocking, no side effects
- Use Mailpit's REST API (`http://localhost:8025/api/v1/messages`) to inspect sent emails
- Clear captured emails in `beforeEach` to ensure test isolation
- Web UI at `http://localhost:8025` for manual debugging
- Tests the full SMTP transport path — if the SMTP config is wrong, the test fails
