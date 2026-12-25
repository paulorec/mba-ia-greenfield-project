# phase-03-videos — Progress

**Status:** completed
**SIs:** 13/13 completed

### SI-03.1 — Infra: dependências, namespaces de configuração e variáveis de ambiente
- **Status:** completed
- **Tests:** 11 passing (`src/config/env.validation.integration-spec.ts`); existing `test/app.e2e-spec.ts` still passing; `tsc --noEmit` OK
- **Observations:**
  - Local `.env` (gitignored) received the same new keys as `.env.example` so the dev container and Jest (`setupFiles: dotenv/config`) boot with the now-required `S3_ACCESS_KEY`/`S3_SECRET_KEY`.
  - Installed versions: `@aws-sdk/client-s3@^3.1179.0`, `@aws-sdk/s3-request-presigner@^3.1179.0`, `bullmq@^6.7.10`, `@nestjs/bullmq@^12.0.2`; `npm install` reported pre-existing audit advisories (out of scope).

### SI-03.2 — Infra: MinIO, Redis e video-worker no Docker Compose
- **Status:** completed
- **Tests:** no tests (Infra) — ACs verified manually: all 6 services `running`, `minio`/`redis` `healthy`; `ffprobe`/`ffmpeg` 5.1.9 in `nestjs-api` and `video-worker`; `http://minio:9000/minio/health/live` → 200 and `redis:6379` → `PONG` from inside `nestjs-api`; MinIO console → 200 on host `:9001`
- **Observations:**
  - MinIO healthcheck uses `curl` (present in `pgsty/minio:RELEASE.2026-08-04T00-00-00Z`; the image has no `wget`).
  - `MINIO_ROOT_USER`/`MINIO_ROOT_PASSWORD` are interpolated from `S3_ACCESS_KEY`/`S3_SECRET_KEY` in `.env` (Compose reads `.env` for interpolation), with defaults matching `.env.example`.
  - Redis pinned to `redis:8-alpine`.

### SI-03.3 — StorageModule: clients S3 interno/público, multipart e URLs pré-assinadas
- **Status:** completed
- **Tests:** 14 passing in `src/storage` (module compile, storage-keys, StorageService unit, StorageService integration against MinIO); env validation spec re-run green (11); `tsc` + eslint OK
- **Observations:**
  - **Plan vs reality:** MinIO rejects a lifecycle rule containing only `AbortIncompleteMultipartUpload` (`InvalidArgument`; it requires an `Expiration` action alongside, which would delete videos). With user approval, added `S3_APPLY_LIFECYCLE` (default `true` for AWS S3; `false` in `.env`/`.env.example` for MinIO) and `MINIO_API_STALE_UPLOADS_EXPIRY=24h` in `compose.yaml`; recorded as a Revision on `phase-03-videos/TD-12` (mirrored in `context.md`, `sources_mtime` refreshed in `context.md`/`validation.md`).
  - Added `src/storage/storage.service.spec.ts` (unit) to cover the AWS S3 lifecycle branch, which cannot be exercised against MinIO — one extra test file beyond the SI's Tests table.
  - Test helper `requestPresigned()` rewrites only the TCP destination to `minio:9000` and keeps the signed `Host` header, so URLs signed for `localhost:9000` validate from inside the container.
  - The plan's own `sources_mtime` for the decisions doc is now older than the file (expected after a Revision); a future `/plan-build 03` would route to append-mode and pick it up.

### SI-03.4 — QueueModule: BullMQ + Redis e producer do job de processamento
- **Status:** completed
- **Tests:** 5 passing (`src/queue/queue.module.spec.ts`, `src/queue/video-processing.producer.integration-spec.ts` against Redis); `tsc` + eslint OK
- **Observations:**
  - **Version deviation:** `@nestjs/bullmq` pinned to `^11.0.5` (plan/library-refs said `^12.0.2`). v12 and its `@nestjs/bull-shared` are ESM-only and Jest's CommonJS loader cannot require them; v11.0.5 is CJS, peers Nest 11 and accepts `bullmq ^6`. `library-refs.md` updated with the note.
  - BullMQ 6 made `ioredis` an optional peer dependency; added `ioredis@^5.11.1` as a direct dependency (not in the plan's install list).
  - BullMQ 6 removed `queue.client`; the "test prefix only" assertion uses `getJob` on a second queue with the development prefix instead of raw Redis keys.
  - `queue.module.spec.ts` (unit) overrides the queue provider with a stub so the compile test does no Redis I/O, per the `*.spec.ts` no-I/O rule.
  - Fix loop used 3/3 attempts (ESM import → `queue.client` typing → missing `ioredis`).

### SI-03.5 — Entidade Video, migration e geração de `public_id`
- **Status:** completed
- **Tests:** 11 passing (`video.entity.integration-spec.ts`, `public-id.util.spec.ts`, `videos.module.spec.ts`, `migrations.integration-spec.ts`), stable across 5 consecutive runs; full `npm test` green (179 tests, 32 suites) after the cross-file entity-array change
- **Observations:**
  - Migration `1796033474398-CreateVideos` generated via `migration:generate`; `migration:run` → `migration:revert` (removes table and `video_status` type) → `migration:run` verified on the dev DB.
  - Adding the inverse `Channel.videos` relation required adding `Video` to the `ALL_ENTITIES` arrays of 10 existing test files (TypeORM fails to build `Channel` metadata otherwise) — mechanical change, no behavior change in those suites.
  - `migrations.integration-spec.ts` dropped tables with parallel `DROP ... CASCADE` (`Promise.all`); with the FK-linked `videos` table this intermittently deadlocked and left the shared DB half-dropped. Replaced with a single `DROP TABLE IF EXISTS … CASCADE` statement.
  - `bigint` (`size_bytes`) and `numeric` (`duration_seconds`) columns use value transformers so they are read back as `number`.
  - Pre-existing ESLint `no-unsafe-argument` warnings in `auth.service.spec.ts`, `channels.service.spec.ts` and `auth.service.integration-spec.ts` (not on lines changed here) — out of scope.

### SI-03.6 — Endpoint POST /videos/uploads (pré-cadastro do rascunho + abertura do multipart)
- **Status:** completed
- **Tests:** 26 passing in `src/videos` + `channels.service.integration-spec.ts` (unit: initiate branches + `titleFromFileName`; integration: draft + MinIO multipart; `findByUserId`); 6 passing in spec-derived `test/videos-upload-initiate.e2e-spec.ts` (from `nestjs-project/specs/videos-upload-initiate.plan.md`)
- **Observations:**
  - Added `test/helpers/videos-e2e.ts` (boot AppModule like `main.ts` with test bucket/queue prefix; register → mark confirmed in DB → login, clearing throttler storage) — reused by the remaining video e2e specs.
  - `videos.module.spec.ts` now follows the project's existing module-spec pattern (real `TypeOrmModule.forRoot` test data source) because `VideosModule` imports `ChannelsModule` and `StorageModule`.
  - A user without a channel makes `initiate` throw a plain `Error` (500) — not reachable through the API, since registration always creates the channel; not in the Error Catalog.
  - Pre-existing ESLint `no-unsafe-argument` warnings in `src/channels/channels.service.spec.ts` (untouched) — out of scope.

### SI-03.7 — Endpoints POST /videos/:id/uploads/complete e DELETE /videos/:id/uploads
- **Status:** completed
- **Tests:** 26 passing in `src/videos` (unit `video-uploads.service.spec.ts`, `videos.module.spec.ts`, integration `video-uploads.service.integration-spec.ts` against DB + MinIO + Redis); 13 passing e2e (`test/videos-upload-complete-abort.e2e-spec.ts` 7 new, `test/videos-upload-initiate.e2e-spec.ts` 6 regression); `tsc` + eslint OK
- **Observations:**
  - Added `StorageService.deleteObject(key)` (not listed in the SI) — needed by action 2 to remove the object when `HeadObject.ContentLength` ≠ declared size.
  - `videos.module.spec.ts` now loads `queueConfig` and overrides the queue token with a stub (no Redis I/O in a unit spec), since `VideosModule` imports `QueueModule`.
  - Fresh checkout had no `nestjs-project/.env` (gitignored); created from `.env.example`. `.env.example` line `MAIL_FROM="StreamTube" <noreply@streamtube.com>` is not shell-safe and breaks Docker Compose/dotenv parsing (the CLAUDE.md "Environment File Conventions" case) — local `.env` was fixed by quoting the whole value; fixing `.env.example` itself is a separate out-of-scope task.
  - The earlier "Jest did not exit" was a side effect of setup failing without `.env`; with a valid `.env` all suites exit cleanly without `--forceExit`.

### SI-03.8 — MediaModule: wrapper de ffprobe/ffmpeg (metadados e thumbnail)
- **Status:** completed
- **Tests:** 11 passing in `src/media` (unit `run-process.spec.ts`; integration `media-probe.service.integration-spec.ts` and `thumbnail.service.integration-spec.ts` with real ffprobe/ffmpeg reading from MinIO via presigned URL); `tsc` + eslint OK
- **Observations:**
  - The timeout is a `runProcess` option, with each service's default as a constant (probe 60 s, thumbnail 120 s). The plan names no env key for it, so none was added.
  - `MediaSourceUnreadableError` lives in `src/media/media.errors.ts`. It is a plain `Error`, not a `DomainException`, because the worker consumes it and it is never an HTTP response. The worker maps it to `failure_reason = SOURCE_UNREADABLE` in SI-03.9.
  - Added a test helper `src/test/media-storage.ts`, not listed in the SI. It builds the Storage + Media testing module and uploads a fixture to get an internal presigned GET URL, so both integration specs read the source over HTTP, as AC #4 requires.
  - `ffprobe`/`ffmpeg` are also run with `-v error`, so stderr only carries real errors.
  - The thumbnail test uses a 1920×1080 fixture to prove the scale-down to 1280. It reads the JPEG width back with `MediaProbeService`.

### SI-03.9 — Video worker: entrypoint, WorkerModule e consumer `process-video`
- **Status:** completed
- **Tests:** 19 passing in `src/worker` (unit `video-processing.consumer.spec.ts`, `worker.module.spec.ts`; integration `video-processing.consumer.integration-spec.ts` with an in-process worker against DB + MinIO + Redis + ffmpeg); `tsc` + eslint OK. AC #1 verified manually: after `docker compose up -d video-worker` the container runs `npm run worker:dev`, logs "Video worker consuming video-processing", exposes no ports, and holds a blocking `bzpopmin` on `bull:video-processing` in Redis.
- **Observations:**
  - **Plan vs reality:** `worker:dev` uses its own `tsconfig.worker.json` with `outDir: dist-worker`, also added to `.gitignore`. Both containers share the bind mount and `nest-cli.json` has `deleteOutDir: true`, so sharing `dist/` would let one container's watch build delete the other's output. `tsconfig.worker.json` must exclude `dist-worker`, or `tsc` treats its own `.d.ts` output as input (TS5055). `worker:start` still runs `node dist/worker`, the production build from `nest build`, as the plan says.
  - The AC #5 retry test enqueues directly with the same job contract and a short `fixed` backoff (50 ms) instead of the producer's 5 s exponential backoff, to keep the suite fast. Storage being unavailable is simulated with `jest.spyOn(storage, 'presignGetObject')`. The unit spec covers the "failed only on the last attempt" decision.
  - An ffmpeg **timeout** during thumbnail extraction stays retryable. Only a non-zero exit becomes `THUMBNAIL_FAILED`, because a timeout may come from slow storage.
  - `WorkerModule` lists its TypeORM entities explicitly (`User`, `Channel`, `RefreshToken`, `VerificationToken`, `Video`) instead of `autoLoadEntities`, since `Video`'s relations need that metadata and the worker has no feature modules for it.
  - Failure codes live in `src/worker/processing-failure-reason.ts` (`ProcessingFailureReason` enum).
  - The re-delivery idempotency test uses a distinct jobId to get past de-duplication, then asserts that `updated_at`, `processed_at` and the thumbnail ETag are unchanged.

### SI-03.10 — Endpoint GET /videos/:publicId (URL única + status e metadados)
- **Status:** completed
- **Tests:** 6 new passing (unit `src/videos/dto/video-response.dto.spec.ts` 3, integration `src/videos/videos.service.integration-spec.ts` 3) + 5 new e2e (`test/videos-get.e2e-spec.ts`); regression green: all `src/videos` (40) and e2e videos-upload-initiate, videos-upload-complete-abort, swagger (24 e2e total); `tsc` + eslint OK
- **Observations:**
  - `toVideoResponse(video, presignThumbnail)` takes the presign as a callback, so the mapper stays a pure, unit-testable function. `VideosService.toResponse` binds it to `StorageService.presignGetObject` with the public client and `upload.playbackUrlTtlSeconds`. The plan's `PLAYBACK_URL_TTL_SECONDS` is the env key behind that config field, which already existed since SI-03.1.
  - The ownership lookup now exists twice: `VideosService.findOwnedByPublicId` searches by public id, and `VideoUploadsService.findOwnedDraft` by id plus a draft check. A possible follow-up is to make `VideoUploadsService` reuse a `VideosService` owner lookup by id. That is out of scope here, because it would change SI-03.7 code.
  - The e2e seeds a minimal JPEG byte sequence in the bucket for the ready video's thumbnail. The test asserts the served `Content-Type: image/jpeg`. A real JPEG is already covered in SI-03.8/SI-03.9.

### SI-03.11 — Endpoints GET /videos/:publicId/stream e GET /videos/:publicId/download
- **Status:** completed
- **Tests:** 11 new passing: unit `src/videos/videos.service.spec.ts` (9) and integration `src/videos/videos.service.integration-spec.ts` (+2, against MinIO: Range → 206, download → `attachment`). 5 new e2e in `test/videos-playback.e2e-spec.ts`. Regression green: all `src/videos` (51) and e2e videos-get, swagger. `tsc` + eslint OK.
- **Observations:**
  - The redirect uses `@Redirect()` with a dynamic `{ url, statusCode: 302 }` return plus `@Header('Cache-Control', 'no-store')`. That is one of the two options the plan offers. It avoids `@Res`, so Nest keeps handling the response and domain exceptions still go through `DomainExceptionFilter`.
  - `attachmentDisposition()` is exported from `videos.service.ts`. Non-ASCII characters, `"` and `\` become `_` in the quoted fallback `filename`, and `filename*=UTF-8''…` is added only when the name is not plain printable ASCII (RFC 6266/5987, with `'()*` also percent-encoded).
  - The shared 401/404/409 OpenAPI responses of both endpoints live in a local `PlaybackErrorResponses()` decorator built with `applyDecorators`.
  - `videos.service.integration-spec.ts` now uses the real `StorageModule` on the test bucket instead of the `StorageService` stub from SI-03.10.

### SI-03.12 — Teste ponta a ponta do pipeline: upload → processamento → streaming
- **Status:** completed
- **Tests:** 3 passing (`test/videos-pipeline.e2e-spec.ts`: 2-part upload → ready → thumbnail JPEG → stream 206 → download attachment; non-video → failed/SOURCE_UNREADABLE; 2 concurrent uploads → distinct publicIds, both ready); `tsc` + eslint OK
- **Observations:**
  - Added an optional `videoBitrate` to `src/test/video-fixture.ts`. It switches the encode to constant bitrate (`-b:v/-minrate/-maxrate/-bufsize` + `nal-hrd=cbr`), so a 3 s 640×360 fixture reliably lands between 5 and 10 MiB. That makes it 2 parts with `UPLOAD_PART_SIZE_BYTES` = 5 MiB (S3 minimum). The suite asserts that range, so a future ffmpeg change cannot silently make it a single part.
  - The worker runs in-process via `NestFactory.createApplicationContext(WorkerModule)` after `bootstrapVideosApp()` has set the test bucket and queue prefix. The `video-worker` container keeps consuming the dev prefix `bull`, so it never takes test jobs.
  - The suite restores `UPLOAD_PART_SIZE_BYTES` in `afterAll`.

### SI-03.13 — Documentação: guia de testes, OpenAPI exportado e CLAUDE.md com a seção de vídeos
- **Status:** completed
- **Tests:** no tests (documentation). AC checks: `openapi.json` regenerated with all 6 video endpoints and their error responses; existing `src/openapi-export.integration-spec.ts` passes (9); every file, script and service cited in both CLAUDE.md exists (`compose.yaml` services `minio`/`redis`/`video-worker`, `src/worker.ts`, `worker:dev`/`worker:start`/`openapi:export`); no "TBD" or "local filesystem" left in the testing guide.
- **Observations:**
  - The testing guide's `artifacts/services.md` also said storage used a "local filesystem"/"local adapter" in two places outside the files named by the SI. Both lines were updated so the guide is consistent, which is what AC #4 requires.
  - The Storage and Queue sections of `references/external-systems.md` were rewritten around the real helpers: `useTestBucket`, `emptyBucket`, `requestPresigned`, `createVideoFixture`, `useTestQueuePrefix`, `obliterateQueue`, and the in-process worker pattern.


## Final verification (2026-12-25)

- `npm test`: 43 suites, 253 tests passing
- `npm run test:e2e`: 8 suites, 78 tests passing
- `npx tsc --noEmit`: exit 0
- `npm run lint`: 0 errors. 40 `no-unsafe-argument` warnings, all in files older than Phase 03: `auth.service.spec.ts`, `auth.service.integration-spec.ts`, `channels.service.spec.ts`, `mail.service.integration-spec.ts`
- `npm run build`: exit 0
