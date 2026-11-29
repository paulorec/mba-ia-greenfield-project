# phase-03-videos — Progress

**Status:** in_progress
**SIs:** 2/13 completed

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
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.4 — QueueModule: BullMQ + Redis e producer do job de processamento
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.5 — Entidade Video, migration e geração de `public_id`
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.6 — Endpoint POST /videos/uploads (pré-cadastro do rascunho + abertura do multipart)
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.7 — Endpoints POST /videos/:id/uploads/complete e DELETE /videos/:id/uploads
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.8 — MediaModule: wrapper de ffprobe/ffmpeg (metadados e thumbnail)
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.9 — Video worker: entrypoint, WorkerModule e consumer `process-video`
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.10 — Endpoint GET /videos/:publicId (URL única + status e metadados)
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.11 — Endpoints GET /videos/:publicId/stream e GET /videos/:publicId/download
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.12 — Teste ponta a ponta do pipeline: upload → processamento → streaming
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.13 — Documentação: guia de testes, OpenAPI exportado e CLAUDE.md com a seção de vídeos
- **Status:** pending
- **Tests:** —
- **Observations:** none
