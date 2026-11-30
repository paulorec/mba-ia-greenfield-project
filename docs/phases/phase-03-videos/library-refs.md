---
libs:
  "@aws-sdk/client-s3":
    version: "^3.1179.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-11-29T15:22:47Z"
  "@aws-sdk/s3-request-presigner":
    version: "^3.1179.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-11-29T15:22:47Z"
  "bullmq":
    version: "^6.7.10"
    context7_id: "/taskforcesh/bullmq"
    fetched_at: "2026-11-29T15:22:47Z"
  "@nestjs/bullmq":
    version: "^11.0.5"
    context7_id: "/nestjs/bull"
    fetched_at: "2026-11-29T15:22:47Z"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-11-29T12:22:20-03:00"
---

# Library References — phase-03-videos

Distilled from Context7 for the surfaces the decided TDs use. Versions are the latest published on npm at fetch time (verified with `npm view`); `@nestjs/bullmq@12.0.2` declares peers `bullmq ^3 || ^4 || ^5 || ^6` and `@nestjs/common|core ^10 || ^11 || ^12` — compatible with the installed NestJS 11.

Non-npm dependencies decided in this phase (no Context7 entry): `ffmpeg`/`ffprobe` installed via `apt` in the dev image (TD-09); MinIO image `pgsty/minio` with a pinned `RELEASE.*` tag (TD-01, latest seen `RELEASE.2026-08-04T00-00-00Z`); `redis` image for BullMQ (TD-07). `fluent-ffmpeg` is deprecated on npm and must not be used (TD-09).

### @aws-sdk/client-s3

Used by: `phase-03-videos/TD-02`, `TD-03`, `TD-04`, `TD-06`, `TD-09`, `TD-12`, `TD-13`.

- **Client against MinIO** — `new S3Client({ endpoint, region, forcePathStyle: true, credentials: { accessKeyId, secretAccessKey } })`. `forcePathStyle` (renamed from v2 `s3ForcePathStyle`) puts the bucket in the URL path, required by MinIO. Two instances per TD-02: internal endpoint (`http://minio:9000`) for server calls, public endpoint (`S3_PUBLIC_ENDPOINT`) only for presigning.
- **Multipart lifecycle (TD-03)** — `CreateMultipartUploadCommand({ Bucket, Key, ContentType })` → `UploadId`; parts are uploaded by the client via presigned `UploadPartCommand({ Bucket, Key, UploadId, PartNumber })` URLs; `ListPartsCommand({ Bucket, Key, UploadId })` returns `Parts[{ PartNumber, ETag, Size }]`; `CompleteMultipartUploadCommand({ Bucket, Key, UploadId, MultipartUpload: { Parts: [{ PartNumber, ETag }] } })` — parts must be ordered by `PartNumber` (1..10,000), otherwise `400 InvalidPartOrder`; `AbortMultipartUploadCommand({ Bucket, Key, UploadId })`.
- **ETag via ListParts** — `lib-storage` notes that a browser/presigned part upload with no `ETag` in the response usually means the bucket CORS does not expose `ETag`. Collecting ETags server-side with `ListParts` at completion (TD-03) removes that client dependency.
- **Integrity caveat** — presigned `UploadPart` URLs are signed with `X-Amz-Content-Sha256: UNSIGNED-PAYLOAD`; the body is not covered by the signature. Size is re-checked at completion with `HeadObjectCommand({ Bucket, Key })` → `ContentLength` (TD-04).
- **Reads** — `GetObjectCommand({ Bucket, Key, Range?, ResponseContentDisposition?, ResponseContentType? })`. `response-content-disposition` overrides **require a signed request** (presigned URL) — exactly the TD-13 download path (`attachment; filename="…"`).
- **Thumbnail write (worker)** — `PutObjectCommand({ Bucket, Key: 'videos/{videoId}/thumbnail.jpg', Body, ContentType: 'image/jpeg' })`.
- **Bucket bootstrap (TD-02/TD-12)** — `HeadBucketCommand` / `CreateBucketCommand` for idempotent creation at boot; `PutBucketLifecycleConfigurationCommand({ Bucket, LifecycleConfiguration: { Rules: [{ ID, Status: 'Enabled', Filter: { Prefix: 'videos/' }, AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 } }] } })`.

### @aws-sdk/s3-request-presigner

Used by: `phase-03-videos/TD-02`, `TD-03`, `TD-09`, `TD-13`.

- `import { getSignedUrl } from '@aws-sdk/s3-request-presigner'` → `await getSignedUrl(client, command, { expiresIn })`; `expiresIn` in seconds, default `900`.
- Works for any command: `UploadPartCommand` (upload parts, TD-03), `GetObjectCommand` (stream/download redirects, TD-13; worker ffprobe/ffmpeg input over the internal endpoint, TD-09).
- The presigner adds `content-type` to unsignable headers and forces `UNSIGNED-PAYLOAD`; the signature covers the **host**, so the URL must be produced by the client whose endpoint the consumer will reach (public client for browsers, internal client for the worker) — rewriting the host afterwards invalidates the signature.

### bullmq

Used by: `phase-03-videos/TD-07`, `TD-08`, `TD-12`.

- **Retries** — `queue.add(name, data, { attempts: 3, backoff: { type: 'exponential', delay: 1000 } })`; exponential delay is `2^(attempts-1) * delay` ms. Without `attempts` a failed job is not retried; without `backoff` it retries immediately.
- **Unrecoverable failures (TD-12)** — `throw new UnrecoverableError(msg)` (from `bullmq`) moves the job to failed **without retries**, overriding `attempts`.
- **De-duplication (TD-08)** — jobs added with the same `jobId` are treated as duplicates; only the first is added. Caveat: if `removeOnComplete` / `removeOnFail` removed the earlier job, a new job with the same id can be added.
- **Retention** — `removeOnComplete: { count: N }`, `removeOnFail: { count: M }` on the worker/job options.
- **Test cleanup (TD-15)** — `await queue.obliterate()` irreversibly removes a queue and all its jobs (use only on the test-scoped queue name). `queue.getJobs(['waiting'])` to assert enqueued jobs.
- BullMQ 6 also ships a PostgreSQL backend (`createPostgresBackend`); **not used** — TD-07 chose the Redis backend.

### @nestjs/bullmq

> **Version note (2026-11-30, /implement SI-03.4):** pinned to `^11.0.5` instead of `^12.0.2`. `@nestjs/bullmq@12` (and `@nestjs/bull-shared@12`) are ESM-only (`"type": "module"`), which Jest's CommonJS module loader in this project cannot `require`. `@nestjs/bullmq@11.0.5` is CommonJS, peers `@nestjs/common|core ^11` and accepts `bullmq ^6` — same API surface used below. In BullMQ 6 the `Queue` no longer exposes `queue.client`; use job APIs (`getJob`, `getJobs`) instead. BullMQ 6 also made `ioredis` an **optional peer dependency** — it must be installed explicitly (`ioredis@^5`), otherwise creating a `Queue` throws "BullMQ could not load the optional 'ioredis' package".

Used by: `phase-03-videos/TD-07`, `TD-08`.

- Install: `npm i --save @nestjs/bullmq bullmq`.
- **Root config** — `BullModule.forRootAsync({ imports: [ConfigModule], useFactory: (cfg) => ({ connection: { host, port } }), inject: [...] })`; with the project's namespaced configs (inherited convention) inject the `registerAs` factory key (`@Inject(queueConfig.KEY)` / `inject: [queueConfig.KEY]`) instead of `ConfigService.get`.
- **Queue registration** — `BullModule.registerQueue({ name: 'video-processing', defaultJobOptions?: {...} })`; producer injects it with `@InjectQueue('video-processing') queue: Queue`.
- **Consumer** — `@Processor('video-processing') class VideoProcessingConsumer extends WorkerHost { async process(job: Job): Promise<unknown> { … } }`; throwing fails the job and triggers retries per job options. `this.worker` is available only after `onModuleInit` registration (use from `onApplicationBootstrap`, not the constructor).
- **Events** — `@OnWorkerEvent('failed' | 'completed' | 'active')` methods inside the `@Processor` class (TD-12 uses `failed` to persist `status = failed` once attempts are exhausted).
- **Worker process (TD-08)** — the processor is registered only in the worker's module tree booted by `NestFactory.createApplicationContext(WorkerModule)`; the API module tree registers the queue (producer) but not the `@Processor`, so the API container does not consume jobs.
- `extraOptions: { manualRegistration: true }` defers worker registration until `BullRegistrar.register()` — available if tests need to control when the consumer starts.
