---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-11-29
scope_description: "Backend foundation for video upload and processing: object storage runtime and layout, background queue technology, 10GB direct-to-storage upload protocol, upload completion trigger, video worker runtime and FFmpeg integration, thumbnail policy, unique public URL, streaming/download delivery and access, video status lifecycle and failure handling, and test strategy for the new infrastructure."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — backend that delivers the videos module (upload handshake, status lifecycle, stream/download endpoints), the new infrastructure in `compose.yaml` (object storage, queue, video worker) and the video worker itself.
- `next-frontend/` — no open decision in this document. Phase 03's capability bullets contain no screen bullet (unlike Fase 02's "Telas de …"); the video management UI belongs to Fase 04 ("Painel de gerenciamento de vídeos do canal") and the player/download UI to Fase 05 ("Player de vídeo…", "Botão de download do vídeo"). TD-03 and TD-10 are `Cross-layer` because they fix the HTTP contract a future client must follow, but no frontend code is produced in this phase.

**Inherited constraints (not reopened):** `phase-01-configuracao-base/TD-01..TD-04` (`@nestjs/config` + Joi validation + namespaced `registerAs` configs shared with the TypeORM CLI — every new env key below goes through this path); `phase-02-auth/TD-02` (custom JWT guard, global); `phase-02-auth/TD-06` (class-validator DTOs); `phase-02-auth/TD-07` (custom domain exception filter — new video errors use it); `phase-02-auth/TD-08` (`@nestjs/throttler`); `openapi-docs-nestjs/TD-01..TD-02` (`@nestjs/swagger` + exported `openapi.json` — new endpoints must be documented). Object storage **technology** is fixed by the architecture (`docs/diagrams/software-arch.mermaid`: "S3 or MinIO") — this document decides how it runs and is used, not which storage.

**Research findings that shape the options** (verified 2026-11-29):

- The official `minio/minio` image can no longer be pulled anonymously (`docker manifest inspect minio/minio:latest` → `denied`; MinIO moved the community edition to source-only distribution in Oct/2025). `quay.io/minio/minio` has no `latest` manifest either. Pullable alternatives: `pgsty/minio` (community fork, versioned tags, latest `RELEASE.2026-08-04T00-00-00Z`) and `cgr.dev/chainguard/minio` (free tier is `latest`-only).
- `fluent-ffmpeg` is deprecated on npm ("Package no longer supported") and its GitHub repository is archived.
- S3 single `PutObject` is capped at 5 GB; multipart upload allows up to 10,000 parts of 5 MiB–5 GiB each — a 10GB file **requires** multipart.
- BullMQ 6.x (`bullmq@6.7.10`, `@nestjs/bullmq@12.0.2`, peer `@nestjs/common ^11`) now ships an optional PostgreSQL backend (`createPostgresBackend`) besides Redis.

---

## TD-01: Object Storage Local Runtime (MinIO image source)

**Scope:** Repo-wide

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** The architecture fixes S3/MinIO, and the dev environment runs entirely in Docker Compose (Fase 01). The canonical image `minio/minio` is no longer pullable, so `compose.yaml` needs a concrete, reproducible image choice. The application code is unaffected (it speaks the S3 API via the AWS SDK, TD-02), so this only constrains `compose.yaml` and the docs.

**Options:**

### Option A: `pgsty/minio` community fork (pinned release tag)
- Community-maintained fork of `minio/minio` published to Docker Hub with versioned `RELEASE.*` tags (multi-arch).
- **Pros:** Drop-in replacement (same binary, same `server /data --console-address` CLI, same env vars). Pinnable tag → reproducible builds. ~5.8M pulls; actively updated.
- **Cons:** Third-party maintainer — supply-chain trust is on a community project, not MinIO Inc.

### Option B: `cgr.dev/chainguard/minio`
- Chainguard rebuilds MinIO from upstream source into a minimal, hardened image; free tier exposes only `latest`.
- **Pros:** Reputable publisher, minimal CVE surface.
- **Cons:** Free tier is `latest`-only — pin requires digest pinning; distroless image (no shell) makes healthchecks and debugging harder; entrypoint/args differ from upstream docs.

### Option C: Build MinIO from source in the repo
- A Dockerfile that compiles a tagged MinIO release from source (Go) and is built by Compose.
- **Pros:** No third-party image trust; full control of the version.
- **Cons:** Slow first build, Go toolchain in the build, more maintenance in the repo for a dev-only dependency.

**Recommendation:** **Option A (`pgsty/minio`, pinned tag)** — it is the only option that is simultaneously pullable, version-pinnable and a drop-in for the MinIO documentation the team will consult; the storage is dev-only (production swaps to S3 via the same SDK config), which bounds the third-party trust risk.

**Decision:** A (`pgsty/minio`, pinned `RELEASE.*` tag)

---

## TD-02: Storage Layout and Access Topology (buckets, keys, internal vs public endpoint)

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** The API, the worker and the client all touch storage. Three things must be consistent across `compose.yaml`, the Joi env schema, the storage config and the worker: (1) how objects are organized, (2) how buckets come into existence, and (3) which hostname presigned URLs are signed for. Point (3) is the trap: SigV4 signs the `Host`, so a URL signed for `http://minio:9000` (the Compose service name — mandatory for server-side calls per CLAUDE.md) is unreachable from a browser, and re-writing the host afterwards breaks the signature. Depends on TD-01.

**Options:**

### Option A: Single private bucket, prefixed keys by video id, two S3 clients (internal + public endpoint)
- One private bucket (e.g. `streamtube-videos`) with keys `videos/{videoId}/source` and `videos/{videoId}/thumbnail.jpg`, derived from the internal UUID (never the user's filename). The API creates the bucket idempotently at boot. A server-side `S3Client` uses `S3_ENDPOINT=http://minio:9000`; a second client configured with `S3_PUBLIC_ENDPOINT` (e.g. `http://localhost:9000`) is used **only** to presign URLs handed to clients.
- **Pros:** One bucket = one CORS/lifecycle policy. Keys are collision-free and safe. Swapping to AWS S3 = set both endpoints to the S3 endpoint. Presigned URLs work from the browser while server traffic stays on the Compose network.
- **Cons:** Two client instances to configure; `S3_PUBLIC_ENDPOINT` is one more env key.

### Option B: Two buckets (`videos`, `thumbnails`), same two-client topology
- Same as A but source files and thumbnails live in separate buckets.
- **Pros:** Independent policies per asset type (e.g. a public-read thumbnails bucket later).
- **Cons:** Two buckets to create/configure in every environment and test; no Phase 03 capability needs different policies yet.

### Option C: Single endpoint for everything, made resolvable on both sides
- One `S3_ENDPOINT` used for both server calls and presigning, made reachable from the host by mapping a hostname (e.g. `minio` in `/etc/hosts`, or `host.docker.internal`).
- **Pros:** One client, one env key.
- **Cons:** Requires manual host-machine setup or violates the "Compose service name as host" rule; brittle for anyone cloning the repo.

**Recommendation:** **Option A** — a single private bucket with id-based keys is the minimum that covers both asset types, and the internal/public endpoint split is the only way to respect the Compose-service-name rule while still handing the browser valid presigned URLs. Env keys introduced: `S3_ENDPOINT`, `S3_PUBLIC_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_BUCKET` (forcePathStyle on, required by MinIO).

**Decision:** A (single private bucket, id-based keys, internal + public-endpoint S3 clients)
**Libraries:** @aws-sdk/client-s3, @aws-sdk/s3-request-presigner

---

## TD-03: Upload Protocol for Files up to 10GB

**Scope:** Cross-layer

**Capability:** Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance

**Context:** A 10GB file must not flow through — or hold a connection on — the API process. S3's single-PUT cap is 5 GB, so any direct-to-storage path must be multipart. The protocol is a contract between the backend (handshake endpoints) and whatever client uploads (future frontend, `api.http`, e2e tests). Depends on TD-02.

**Options:**

### Option A: S3 multipart upload with presigned part URLs (client → storage direct)
- `POST /videos/uploads` (auth) validates the declared size/type, creates the draft video (TD-05), calls `CreateMultipartUpload` and returns `{ videoId, uploadId, partSize, parts: [{ partNumber, url }] }`. The client `PUT`s each chunk straight to storage. `POST /videos/:id/uploads/complete` makes the API call `ListParts` + `CompleteMultipartUpload` and trigger processing (TD-06). An abort endpoint calls `AbortMultipartUpload`.
- **Pros:** Zero video bytes through the API; parts are retried individually and can be uploaded in parallel; native S3 API (works unchanged on AWS S3). API uses `ListParts` to gather ETags, so the client never needs to read the `ETag` response header (no CORS expose-header dependency).
- **Cons:** Multi-step handshake for the client; presigned URLs must be signed for the public endpoint (TD-02); abandoned multipart uploads consume storage until aborted (TD-12).

### Option B: tus resumable protocol through the API (`@tus/server` + S3 store)
- The API hosts a tus endpoint; the client sends chunks to the API, which streams them into S3 multipart.
- **Pros:** Standard resumable protocol with mature clients (`tus-js-client`), resume after browser restart.
- **Cons:** Every byte of a 10GB file traverses the API container (CPU, network, open connections) — the exact load the capability asks to avoid; adds a protocol layer on top of S3 multipart.

### Option C: Streaming `multipart/form-data` through the API to storage
- The API pipes the request body (busboy/`@aws-sdk/lib-storage`) to S3 as it arrives.
- **Pros:** Simplest client (single form POST).
- **Cons:** Holds one API connection for the whole transfer (minutes to hours for 10GB); no resume — a network blip restarts 10GB; couples upload throughput to API capacity.

**Recommendation:** **Option A** — it is the only option where the API handles just small JSON handshakes while storage absorbs the 10GB transfer, and it keeps the contract on the standard S3 API so the production swap to AWS S3 needs no protocol change.

**Decision:** A (S3 multipart upload with presigned part URLs — client → storage direct)
**Libraries:** @aws-sdk/client-s3, @aws-sdk/s3-request-presigner

---

## TD-04: Upload Limits and Validation Policy

**Scope:** Cross-layer

**Capability:** Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance

**Context:** The limits appear in the Joi env schema/config, in the initiate DTO, in the part-URL generation and in the client chunking loop — they must be one set of values. Depends on TD-03.

**Options:**

### Option A: Declared-size validation at initiate + fixed part size + real validation by ffprobe
- The client declares `fileName`, `contentType` and `size`. API rejects `size > 10 GiB` (10 × 1024³ bytes) and `contentType` not matching `video/*`. Fixed part size (e.g. 64 MiB → 160 parts for 10 GiB, far under the 10,000-part cap). Presigned part URLs expire after a configurable TTL (e.g. 1h). At completion the API compares `HeadObject` size with the declared size; the definitive "is this really a video" check is ffprobe in the worker (unreadable → `failed`, TD-12).
- **Pros:** Cheap, early rejection of oversized/obviously-wrong uploads; deterministic part plan; the MIME header is never trusted for correctness.
- **Cons:** A client can lie about the MIME type — caught only after upload (by ffprobe).

### Option B: Client-chosen part size within S3 bounds
- The client proposes `partSize` (5 MiB–5 GiB); the API validates bounds and part count.
- **Pros:** Clients can tune for their bandwidth.
- **Cons:** More validation branches and test cases; no Phase 03 consumer needs tuning.

### Option C: Magic-bytes sniffing of the first part before completion
- The API reads the first bytes of the uploaded object to validate the container format before accepting completion.
- **Pros:** Rejects non-video files before enqueueing.
- **Cons:** Duplicates what ffprobe already does in the worker; extra storage read on the API hot path.

**Recommendation:** **Option A** — one fixed, env-configurable set of limits (`UPLOAD_MAX_SIZE_BYTES`, `UPLOAD_PART_SIZE_BYTES`, `UPLOAD_URL_TTL_SECONDS`) keeps API, config and client consistent, and delegates content validation to ffprobe, which must run anyway for metadata.

**Decision:** A (declared size ≤ 10 GiB + `video/*`, fixed part size, URL TTL, `HeadObject` check, ffprobe as real validation)

---

## TD-05: Video Status Lifecycle

**Scope:** Backend

**Capability:** Transversal — covers: "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload", "Processamento automático do vídeo após upload (extração de duração e metadados)"

**Context:** The status column is read by the API (what operations are allowed), written by both API and worker, and later extended by Fase 04 ("Fluxo de rascunho → publicação", "Visibilidade do vídeo: público ou unlisted"). The lifecycle must express Phase 03 without blocking Fase 04's publication model.

**Options:**

### Option A: Single processing lifecycle enum; publication added as a separate attribute in Fase 04
- `status` enum: `draft` (pre-registered at upload start, upload in progress) → `processing` (upload completed, job enqueued) → `ready` | `failed`. Transitions are guarded by conditional updates (`UPDATE … WHERE id = $1 AND status = 'processing'`) so retries/duplicates are idempotent. Fase 04 adds visibility/publication as its own column.
- **Pros:** Matches the plan's wording ("pré-cadastro … como rascunho") 1:1; few states; Fase 04 does not have to rewrite Phase 03 transitions.
- **Cons:** "Rascunho" here means "pre-registered, not processed"; Fase 04's "rascunho → publicação" refers to publication — the two meanings must be documented to avoid confusion.

### Option B: Fine-grained enum (`pending_upload`, `uploaded`, `processing`, `ready`, `failed`)
- Separates "upload started" from "upload completed, not yet picked by worker".
- **Pros:** More observable states.
- **Cons:** `uploaded` and `processing` are indistinguishable to any Phase 03 consumer (enqueue happens in the same request as completion); more transitions to test; diverges from the plan's "rascunho" wording.

### Option C: Two columns now (`processing_status` + `publication_status = draft`)
- Model Fase 04's publication axis already in Phase 03.
- **Pros:** No later migration for publication.
- **Cons:** Designs Fase 04's data model ahead of its research — extrapolation beyond Phase 03 capabilities.

**Recommendation:** **Option A** — it maps directly onto the plan's draft pre-registration and keeps Phase 03 within its capabilities; Fase 04 adds publication orthogonally, and the conditional-update guards give the worker idempotent transitions under retries (TD-12).

**Decision:** A (`draft → processing → ready | failed`, conditional-update guarded transitions)

**Revisions:**

- 2026-11-29 — Pre-registration field set fixed: `POST /videos/uploads` accepts `fileName`, `contentType`, `size` and an optional `title`; when `title` is absent the draft title is `fileName` without its extension. The draft row also stores `original_filename`, declared `mime_type` and declared `size_bytes`, linked to the caller's channel. Rationale: resolves phase-03-videos validation AMB-2 (initial title source before Fase 04 owns title editing).

---

## TD-06: Upload Completion Signal (what triggers processing)

**Scope:** Backend

**Capability:** Processamento automático do vídeo após upload (extração de duração e metadados)

**Context:** With direct-to-storage uploads (TD-03) the API does not see the bytes, so something must tell the system the upload finished and processing should start. This couples the storage config, the API and the queue. Depends on TD-03, TD-07.

**Options:**

### Option A: Client-driven `complete` endpoint; API completes the multipart and enqueues
- The client calls `POST /videos/:id/uploads/complete`; in one flow the API completes the multipart, verifies the object (`HeadObject`), transitions `draft → processing` and publishes the processing job.
- **Pros:** Synchronous, testable with supertest; works identically on MinIO and AWS S3; the API already has to call `CompleteMultipartUpload` anyway (TD-03).
- **Cons:** If the client never calls `complete`, the video stays `draft` (handled by TD-12's abandoned-upload policy).

### Option B: Storage event notifications (MinIO/S3 `ObjectCreated` → queue/webhook)
- Storage emits an event on object creation; a consumer transitions the video and enqueues processing.
- **Pros:** Processing starts even without a client callback.
- **Cons:** MinIO notification targets and AWS S3 Event Notifications are configured differently (no single contract for dev and prod); harder to exercise in integration tests; still needs the client to complete the multipart, so it removes no client step.

**Recommendation:** **Option A** — the multipart must be completed by an API call regardless, so making that call the processing trigger adds no client step, stays portable across MinIO/S3 and is directly testable end-to-end.

**Decision:** A (client-driven `complete` endpoint; API completes the multipart and enqueues)

---

## TD-07: Background Queue Technology

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** The architecture leaves the Message Queue as "TBD". The queue connects the API (producer) and the video worker (consumer), needs retries with backoff (TD-12), and must run in Compose as real infrastructure. Installed stack: NestJS 11, PostgreSQL 17, no Redis yet.

**Options:**

### Option A: BullMQ + Redis (`@nestjs/bullmq`)
- Redis-backed job queue with an official NestJS integration (`BullModule.forRoot/registerQueue`, `@Processor` + `WorkerHost`). Adds a `redis` service to `compose.yaml`.
- **Pros:** Official `@nestjs/bullmq@12` supports NestJS 11 / `bullmq@6`; built-in `attempts` + exponential `backoff`, `jobId` de-duplication, concurrency, job events; the most documented NestJS queue path; the queue is a dedicated container, matching the architecture's separate Message Queue.
- **Cons:** One more stateful service (Redis) to run and test against.

### Option B: pg-boss (PostgreSQL-backed)
- Job queue stored in a PostgreSQL schema (`SKIP LOCKED`); `send` with `retryLimit/retryDelay/retryBackoff`, `work` handlers.
- **Pros:** No new infrastructure — reuses PostgreSQL; jobs can be enqueued in the same DB transaction as the status change.
- **Cons:** No official NestJS module (manual provider/lifecycle wiring); the queue is not a separate component (diverges from the architecture's dedicated Message Queue container); job polling adds load to the main database.

### Option C: RabbitMQ (`@golevelup/nestjs-rabbitmq` / amqplib)
- AMQP broker with exchanges/queues; delayed retries via DLX/TTL patterns.
- **Pros:** Full message broker (routing, fan-out) if the platform grows into event-driven integration.
- **Cons:** Retry/backoff is hand-built (DLX + TTL), no job-state API; heaviest operational footprint; capabilities beyond a single processing job queue are unused in Phase 03.

### Option D: BullMQ with its PostgreSQL backend
- Same BullMQ API, using `createPostgresBackend` against the existing PostgreSQL.
- **Pros:** BullMQ ergonomics without Redis.
- **Cons:** Recently added backend with far less production mileage and documentation than the Redis backend; same "queue inside the main DB" trade-off as B; `@nestjs/bullmq` examples all assume Redis.

**Recommendation:** **Option A (BullMQ + Redis)** — it is the only option with a first-party NestJS 11 integration and native retries/backoff/de-duplication, which TD-12 depends on; the cost is one Redis container, which also gives the architecture's Message Queue an explicit, independently observable component in Compose. Env keys introduced: `REDIS_HOST`, `REDIS_PORT`.

**Decision:** A (BullMQ + Redis via `@nestjs/bullmq`)
**Libraries:** bullmq, @nestjs/bullmq

---

## TD-08: Video Worker Runtime and API↔Worker Job Contract

**Scope:** Repo-wide

**Capability:** Transversal — covers: "Serviço de processamento em segundo plano (filas)", "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** The architecture defines a separate "Video Worker (FFmpeg)" container that reads storage and updates the DB. Where its code lives determines how it shares the `Video` entity, configs and TypeORM data source with the API, how it is built/tested, and the shape of `compose.yaml`. The job payload is the contract between the two processes. Depends on TD-07.

**Options:**

### Option A: Same `nestjs-project` codebase, separate entrypoint and Compose service
- A second entrypoint (e.g. `src/worker.ts`) boots a NestJS standalone application context (`NestFactory.createApplicationContext`) with only the worker module (TypeORM, storage, queue processor). `compose.yaml` adds a `video-worker` service built from the same dev image, with `ffmpeg` installed in that image. Job payload is minimal: `{ videoId }`, with `jobId = videoId`; the worker reloads state from the DB.
- **Pros:** Reuses the entity, configs, Joi validation and data source without duplication; one test runner/lint/tsc covers both; separate container scales and fails independently of the API; minimal payload avoids stale data and makes duplicates harmless.
- **Cons:** The API container image also carries `ffmpeg` (shared dev image) — acceptable in dev, can be split by build target later.

### Option B: Separate subproject (`video-worker/`) with its own `package.json`
- An independent Node service sharing only the DB schema and queue name.
- **Pros:** Hard isolation; minimal image per service.
- **Cons:** Duplicates entity/config/migration knowledge across two projects (drift risk); second toolchain for tests/lint/tsc; violates "continuity, not rework" for a single job type.

### Option C: In-process processor inside the API container
- `@Processor` registered in the API's own module.
- **Pros:** Simplest wiring.
- **Cons:** FFmpeg CPU load competes with HTTP handling — contradicts "sem impacto na performance" and the architecture's separate worker container.

**Recommendation:** **Option A** — it delivers the architecture's separate worker container while sharing the TypeORM entity and config namespaces that Fase 01/02 already established, and the `{ videoId }` payload with `jobId = videoId` makes the queue contract trivially idempotent.

**Decision:** A (same `nestjs-project` codebase, separate `src/worker.ts` entrypoint + `video-worker` Compose service; job payload `{ videoId }`, `jobId = videoId`)

---

## TD-09: FFmpeg Integration and Source Access in the Worker

**Scope:** Backend

**Capability:** Transversal — covers: "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** The worker must run ffprobe (duration, codecs, resolution, bitrate) and ffmpeg (one frame) against files up to 10GB stored in object storage. Two coupled choices: how Node invokes FFmpeg, and how FFmpeg reads the source. `fluent-ffmpeg` — the historical default — is deprecated and archived. Depends on TD-02, TD-08.

**Options:**

### Option A: System `ffmpeg`/`ffprobe` (apt) via `child_process.spawn`, reading the source over a presigned HTTP GET URL
- A thin typed wrapper spawns `ffprobe -v error -print_format json -show_format -show_streams <url>` and `ffmpeg -ss <t> -i <url> -frames:v 1 …`. The input is a short-lived presigned GET URL for the **internal** endpoint; FFmpeg's HTTP demuxer uses Range requests, reading only headers/index and the bytes around the seek point.
- **Pros:** No deprecated dependency; arguments are explicit and testable; no 10GB local copy (no temp volume sizing, processing starts immediately); same binary in dev and CI.
- **Cons:** Own wrapper to maintain (parse ffprobe JSON, map exit codes to errors); files with the `moov` atom at the end need an extra Range read (still far less than the full file).

### Option B: `fluent-ffmpeg` wrapper
- Fluent API over the same binaries.
- **Pros:** Familiar API, many examples.
- **Cons:** Deprecated on npm and archived on GitHub — no fixes; contradicts the project rule of following current official documentation.

### Option C: Download the source to a local temp volume, then run FFmpeg on the file
- Worker streams `GetObject` to disk, processes, deletes.
- **Pros:** Local-file seeking is fastest and independent of HTTP behavior.
- **Cons:** Up to 10GB of disk I/O and free space per concurrent job before processing can start; temp-volume sizing and cleanup become operational concerns.

**Recommendation:** **Option A** — ffprobe/ffmpeg over a presigned URL extract metadata and a frame without copying 10GB, and a small `spawn` wrapper replaces a deprecated library with fully controlled, testable arguments.

**Decision:** A (system `ffmpeg`/`ffprobe` via `child_process.spawn`, source read over a presigned HTTP GET URL)

**Revisions:**

- 2026-11-29 — Persisted metadata set fixed: typed columns `duration_seconds`, `width`, `height`, `video_codec`, `audio_codec`, `size_bytes`, `mime_type`, plus a `metadata` `jsonb` column holding the ffprobe summary (`format` + `streams`). Rationale: resolves phase-03-videos validation AMB-1 ("metadados" needed a closed field list and storage shape for the Data Model).

---

## TD-10: Thumbnail Frame Selection and Format

**Scope:** Backend

**Capability:** Geração automática de thumbnail a partir de um frame do vídeo

**Context:** "A frame of the video" needs a deterministic rule the worker implements and tests assert. Depends on TD-09 (seek over HTTP).

**Options:**

### Option A: Frame at a fraction of the duration (e.g. 10%, clamped), JPEG scaled to a max width
- Seek to `min(duration × 0.1, duration − ε)` (fallback `0` for very short clips) using input-side `-ss` (fast keyframe seek), output one JPEG scaled to width 1280 keeping aspect ratio.
- **Pros:** Avoids black intro frames common at t=0; fast seek reads only bytes near the seek point; deterministic for tests.
- **Cons:** Not "representative" by content — just positional.

### Option B: Fixed offset (e.g. 1s)
- **Pros:** Simplest rule.
- **Cons:** Often lands on fades/black frames; needs a fallback for clips shorter than the offset anyway.

### Option C: FFmpeg `thumbnail` filter (most representative of N frames)
- **Pros:** Better visual pick.
- **Cons:** Decodes a batch of consecutive frames — over HTTP that means reading far more data; slower and less deterministic to assert.

**Recommendation:** **Option A** — positional seek at 10% avoids black intros while keeping the HTTP read minimal (TD-09); custom thumbnails are Fase 04's capability ("thumbnail customizada"), so a good-enough automatic frame is sufficient here.

**Decision:** A (frame at 10% of duration with fast input seek, JPEG scaled to ≤1280px width)

---

## TD-11: Unique Public Video Identifier (URL)

**Scope:** Backend

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** Each video needs a stable, unique identifier used in its URL (`/videos/{id}`), created at pre-registration time when no title exists yet. Fase 04 lets the title change and Fase 05 serves unlisted videos "somente via link", so the identifier must be unguessable and independent of mutable fields. It is a contract between DB (unique index), API routes and future clients.

**Options:**

### Option A: Expose the UUID primary key
- **Pros:** No extra column; uniqueness guaranteed by the PK.
- **Cons:** 36-char URLs; leaks the internal key into public URLs, coupling the public contract to the DB identity.

### Option B: Separate short random public id (11-char base64url from 8 random bytes), unique index + retry on collision
- `crypto.randomBytes(8).toString('base64url')` → 11 chars, 64 bits of entropy, stored in `public_id` with a unique index; on the (astronomically rare) unique violation, regenerate and retry.
- **Pros:** Short, URL-safe, unguessable (fits Fase 05 unlisted links); decoupled from the PK and from the title; no new dependency (`node:crypto`), mirroring `phase-02-auth/TD-10`'s random-fallback approach.
- **Cons:** One extra column and index; a retry path to test.

### Option C: Title slug + random suffix
- **Pros:** Human-readable URLs.
- **Cons:** The title does not exist at pre-registration and changes in Fase 04 → either unstable URLs or a stale slug.

**Recommendation:** **Option B** — a dedicated 64-bit random `public_id` gives short, collision-safe, unguessable URLs that survive Fase 04 title edits and support Fase 05 unlisted access, with no new library.

**Decision:** B (11-char base64url `public_id` from 8 random bytes, unique index + retry on collision)

---

## TD-12: Processing Failure Handling and Abandoned Uploads

**Scope:** Backend

**Capability:** Transversal — covers: "Serviço de processamento em segundo plano (filas)", "Processamento automático do vídeo após upload (extração de duração e metadados)"

**Context:** Processing can fail transiently (storage/DB hiccup) or permanently (not a video, corrupt file). Uploads can also be abandoned (client never calls `complete`). The policy spans queue options, worker error handling, the status column and storage lifecycle. Depends on TD-05, TD-07.

**Options:**

### Option A: Bounded retries with exponential backoff, then `failed` with a reason; abandoned uploads aborted by storage lifecycle
- Jobs enqueued with `attempts: 3` and exponential `backoff`. Permanent errors (ffprobe cannot read the input) are marked non-retryable (`UnrecoverableError` in BullMQ) and fail immediately. On final failure the worker sets `status = failed` and a `failure_reason`; the source object is kept. An `AbortIncompleteMultipartUpload` lifecycle rule on the bucket (e.g. after 1 day) reclaims abandoned multipart uploads; their `draft` rows remain.
- **Pros:** Transient errors self-heal; permanent errors surface fast; the failure is visible in the DB as the capability requires; no cron job needed for storage cleanup.
- **Cons:** `draft` rows for abandoned uploads accumulate until a later phase adds cleanup; failed sources occupy storage until removed.

### Option B: No retries — any error marks `failed`
- **Pros:** Simplest; easy to test.
- **Cons:** A transient Redis/MinIO/DB blip permanently fails a 10GB upload's processing.

### Option C: Retries + dead-letter queue with manual reprocess endpoint
- **Pros:** Operators can replay failed jobs.
- **Cons:** Adds an admin/reprocess capability not present in Phase 03's bullets — extrapolation.

**Recommendation:** **Option A** — bounded retries with an explicit unrecoverable path give correct behavior for both transient and permanent failures using BullMQ's built-in options (TD-07), and the bucket lifecycle rule handles abandoned uploads without new scheduled infrastructure.

**Decision:** A (`attempts: 3` + exponential backoff, `UnrecoverableError` → `failed` with `failure_reason`, bucket lifecycle aborts incomplete multipart uploads)

**Revisions:**

- 2026-11-29 — The `AbortIncompleteMultipartUpload` lifecycle rule is applied only when `S3_APPLY_LIFECYCLE=true` (AWS S3, default). MinIO rejects a rule containing only that action (`InvalidArgument`, verified against `pgsty/minio:RELEASE.2026-08-04T00-00-00Z`), so local development sets `S3_APPLY_LIFECYCLE=false` and relies on MinIO's native stale-upload expiry (`MINIO_API_STALE_UPLOADS_EXPIRY=24h` in `compose.yaml`). Rationale: found during /implement SI-03.3; same Option A, storage-specific mechanism for abandoned uploads; user chose the config-flag approach over swallowing the MinIO error.

---

## TD-13: Streaming and Download Delivery

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário"

**Context:** Playback must start without downloading the whole file (HTTP Range / `206 Partial Content`, which HTML5 `<video>` uses natively), and the user must be able to download the file. The architecture shows the frontend streaming **directly from Object Storage**. The choice defines the endpoints a client calls and whether video bytes pass through the API. Depends on TD-02.

**Options:**

### Option A: API redirects (`302`) to short-lived presigned GET URLs; storage serves Range/206
- `GET /videos/:publicId/stream` → 302 to a presigned URL (public endpoint, inline); `GET /videos/:publicId/download` → 302 to a presigned URL with `ResponseContentDisposition: attachment; filename="…"`. Storage answers `Range` requests with `206` natively.
- **Pros:** Matches the architecture (client streams from storage); zero video bytes through the API; seeking works out of the box; access control stays in the API (it decides whether to sign).
- **Cons:** URLs expire (TTL must exceed typical viewing session or the player re-requests); authorization is checked at URL issue time, not per byte.

### Option B: API proxies the stream, forwarding `Range` to `GetObject`
- The API parses `Range`, calls `GetObject` with it and pipes the body with `206`/`Content-Range`.
- **Pros:** Per-request authorization; storage stays fully private to the network.
- **Cons:** All playback traffic flows through the API — the load profile the phase aims to avoid; Range parsing/edge cases owned by the project.

### Option C: Adaptive streaming (HLS/DASH) generated by the worker
- **Pros:** Adaptive bitrate, CDN-friendly.
- **Cons:** Requires transcoding — not in Phase 03 capabilities (only duration/metadata extraction and a thumbnail) and multiplies worker cost for 10GB inputs.

**Recommendation:** **Option A** — presigned redirects implement the architecture's "Frontend → Object Storage: Streams" edge with native Range/206 support and keep the API out of the data path, while still letting the API enforce access before signing (TD-14).

**Decision:** A (`302` redirect to short-lived presigned GET URLs; storage serves Range/206; download with `Content-Disposition: attachment`)

---

## TD-14: Access Policy for Stream and Download in Phase 03

**Scope:** Backend

**Capability:** Transversal — covers: "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário"

**Context:** The project overview allows anonymous viewing, but publication ("Fluxo de rascunho → publicação", visibility public/unlisted) is Fase 04 and "Acesso anônimo à visualização de vídeos" is a Fase 05 bullet. In Phase 03 no video is ever published, so the API must decide who may obtain stream/download URLs now. Depends on TD-05, TD-13.

**Options:**

### Option A: Owner-only (JWT) and only when `status = ready`
- The global JWT guard applies; the API signs URLs only if the video's channel belongs to the caller and the video is `ready`; otherwise 404 (non-owner, to avoid enumeration) or 409 (owner, not ready).
- **Pros:** Never exposes unpublished content; Fase 04/05 widen access by adding visibility rules rather than revoking an existing public behavior.
- **Cons:** Anonymous playback cannot be demonstrated until Fase 05.

### Option B: Public (`@Public`) for any `ready` video, relying on the unguessable `public_id`
- **Pros:** Demonstrates anonymous streaming now.
- **Cons:** Effectively publishes every processed video before the publication flow exists — pre-empts Fase 04/05 decisions.

**Recommendation:** **Option A** — until Fase 04 introduces publication and visibility, every Phase 03 video is a draft, so owner-only access is the only policy that does not leak unpublished content or pre-empt later phases.

**Decision:** A (owner-only via JWT, and only when `status = ready`)

---

## TD-15: Test Strategy for Storage, Queue and Worker

**Scope:** Backend

**Capability:** Transversal — covers: "Serviço de armazenamento de arquivos (vídeos e thumbnails)", "Serviço de processamento em segundo plano (filas)", "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** The existing suites run in the `nestjs-api` container against the shared Compose PostgreSQL with `--runInBand` (Fase 01/02). The new integration/e2e tests need real MinIO, Redis and FFmpeg, plus sample video files, without colliding with dev data.

**Options:**

### Option A: Real Compose services with test-scoped namespaces + generated fixtures
- Integration/e2e tests hit the real `minio` and `redis` services, using a dedicated test bucket and a test-prefixed queue name (configured via the test env), cleaned up per suite. Fixture videos are generated at test setup with `ffmpeg -f lavfi -i testsrc…` (a few KB, seconds long) instead of committing binaries. The worker processor is exercised in-process in integration tests; one e2e test drives upload → complete → worker → `ready`.
- **Pros:** Exercises the real S3 multipart, presign and BullMQ paths (as the challenge requires: "não simule o que dá para rodar de verdade"); consistent with the shared-DB approach already in place; no binary fixtures in git.
- **Cons:** Tests depend on the Compose stack being up (already true for the DB); suites must clean buckets/queues.

### Option B: Testcontainers per suite
- **Pros:** Full isolation per run.
- **Cons:** Docker-in-Docker from inside the `nestjs-api` container; diverges from the established shared-service approach; slower.

### Option C: Mock S3 and queue clients in integration tests
- **Pros:** Fast, no infra.
- **Cons:** Does not validate presigned multipart, Range behavior or job retries — the riskiest parts of the phase; contradicts the challenge's testing requirement.

**Recommendation:** **Option A** — real services with test-scoped bucket/queue names extend the project's existing shared-infrastructure testing model and cover exactly the parts (multipart, presign, retries, FFmpeg) that mocks would hide.

**Decision:** A (real Compose MinIO/Redis with test-scoped bucket and queue names, ffmpeg-generated fixtures)

**Revisions:**

- 2026-11-29 — The testing guide (`.claude/skills/testing-guide-nestjs-project/references/external-systems.md` "Object Storage — Local Filesystem" and the SKILL.md checklist row "Service with side-effect dep (email, storage)") is updated within Phase 03 to "Real (Docker MinIO)", and its "Message Queue" section is updated to the decided BullMQ + Redis. Rationale: resolves phase-03-videos validation IC-1 (testing guide contradicted this TD; user chose to keep real MinIO).

---

## Decisions Summary

| ID | Scope | Decision | Recommendation | Choice |
|----|-------|----------|---------------|--------|
| TD-01 | Repo-wide | Object Storage Local Runtime (MinIO image source) | A — `pgsty/minio`, pinned tag | A |
| TD-02 | Backend | Storage Layout and Access Topology | A — single private bucket, id-based keys, internal + public endpoint clients | A |
| TD-03 | Cross-layer | Upload Protocol for Files up to 10GB | A — S3 multipart with presigned part URLs | A |
| TD-04 | Cross-layer | Upload Limits and Validation Policy | A — declared size ≤ 10 GiB, fixed part size, ffprobe as real validation | A |
| TD-05 | Backend | Video Status Lifecycle | A — `draft → processing → ready \| failed` | A |
| TD-06 | Backend | Upload Completion Signal | A — client `complete` endpoint enqueues | A |
| TD-07 | Backend | Background Queue Technology | A — BullMQ + Redis (`@nestjs/bullmq`) | A |
| TD-08 | Repo-wide | Video Worker Runtime and Job Contract | A — same codebase, separate entrypoint + Compose service, `{ videoId }` payload | A |
| TD-09 | Backend | FFmpeg Integration and Source Access | A — system ffmpeg via `spawn`, input over presigned URL | A |
| TD-10 | Backend | Thumbnail Frame Selection and Format | A — frame at 10% of duration, JPEG ≤1280px wide | A |
| TD-11 | Backend | Unique Public Video Identifier | B — 11-char base64url random `public_id` | B |
| TD-12 | Backend | Processing Failure Handling | A — 3 attempts + backoff, unrecoverable → `failed`, lifecycle aborts incomplete uploads | A |
| TD-13 | Cross-layer | Streaming and Download Delivery | A — 302 to presigned URLs, storage serves Range/206 | A |
| TD-14 | Backend | Access Policy for Stream and Download | A — owner-only, `ready` only | A |
| TD-15 | Backend | Test Strategy for Storage, Queue and Worker | A — real Compose services, test-scoped namespaces, generated fixtures | A |
