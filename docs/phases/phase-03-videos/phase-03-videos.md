---
kind: phase
name: phase-03-videos
test_specs_aware: true
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-11-29T12:23:44-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-11-29T12:23:14-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-11-29T12:22:20-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-11-29T10:52:20-03:00"
  docs/project-plan.md: "2026-11-21T17:53:43-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Deliver video upload of files up to 10GB without impacting the API (direct-to-storage multipart with automatic draft pre-registration), automatic background processing (duration/metadata extraction and thumbnail generation from a frame) through a real queue and video worker, a unique URL per video, and streaming and download — backed by new object storage, queue and worker infrastructure running in Docker Compose.

---

## Step Implementations

### SI-03.1 — Infra: dependências, namespaces de configuração e variáveis de ambiente

**Description:** Instalar as bibliotecas da fase e criar os namespaces `storage`, `queue` e `upload` seguindo o padrão `registerAs` + Joi herdado da Fase 01, para que storage, fila e limites de upload sejam um único conjunto de chaves de ambiente consistente entre API, worker e testes.

**Technical actions:**

1. Instalar em `nestjs-project`: `@aws-sdk/client-s3@^3.1179.0`, `@aws-sdk/s3-request-presigner@^3.1179.0` (per `phase-03-videos/TD-02`, `TD-03`), `bullmq@^6.7.10`, `@nestjs/bullmq@^12.0.2` (per `phase-03-videos/TD-07`) — versões conforme `library-refs.md`; nunca `fluent-ffmpeg` (per `phase-03-videos/TD-09`)
2. Criar `src/config/storage.config.ts` — `registerAs('storage', ...)` lendo `S3_ENDPOINT` (default `'http://minio:9000'`), `S3_PUBLIC_ENDPOINT` (default `'http://localhost:9000'`), `S3_REGION` (default `'us-east-1'`), `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_BUCKET` (default `'streamtube-videos'`) (per `phase-03-videos/TD-02`)
3. Criar `src/config/queue.config.ts` — `registerAs('queue', ...)` lendo `REDIS_HOST` (default `'redis'`), `REDIS_PORT` (default `6379`) (per `phase-03-videos/TD-07`) e `QUEUE_PREFIX` (default `'bull'`; sobrescrito nos testes per `phase-03-videos/TD-15`)
4. Criar `src/config/upload.config.ts` — `registerAs('upload', ...)` lendo `UPLOAD_MAX_SIZE_BYTES` (default `10737418240`), `UPLOAD_PART_SIZE_BYTES` (default `67108864`), `UPLOAD_URL_TTL_SECONDS` (default `3600`) (per `phase-03-videos/TD-04`) e `PLAYBACK_URL_TTL_SECONDS` (default `3600`) (per `phase-03-videos/TD-13`)
5. Atualizar `src/config/env.validation.ts` (todas as chaves novas; `S3_ACCESS_KEY`/`S3_SECRET_KEY` obrigatórias; `UPLOAD_PART_SIZE_BYTES` mínimo 5 MiB), carregar os três namespaces em `AppModule` (`ConfigModule.forRoot({ load })`) e atualizar `.env.example` com valores Compose-compatíveis (hosts = nomes de serviço `minio`/`redis`, per CLAUDE.md "Docker Networking")

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `envValidationSchema` (chaves novas) | Integration: Joi rejeita ausência de `S3_ACCESS_KEY` e `UPLOAD_PART_SIZE_BYTES` < 5 MiB; aplica defaults | `src/config/env.validation.integration-spec.ts` (estender) |

**Dependencies:** none

**Acceptance criteria:**

- A aplicação sobe com o `.env` atualizado e o e2e existente `GET /` continua retornando 200
- Iniciar a aplicação sem `S3_ACCESS_KEY` falha na validação Joi do bootstrap — a aplicação não sobe
- Sem as variáveis opcionais, os namespaces resolvem os defaults documentados (`UPLOAD_MAX_SIZE_BYTES = 10737418240`, `UPLOAD_PART_SIZE_BYTES = 67108864`, `REDIS_HOST = redis`)
- `UPLOAD_PART_SIZE_BYTES` abaixo de 5 MiB (mínimo de parte do S3) é rejeitado no bootstrap

---

### SI-03.2 — Infra: MinIO, Redis e video-worker no Docker Compose

**Description:** Adicionar ao `nestjs-project/compose.yaml` a infraestrutura nova da fase — object storage, broker da fila e o container do worker — e instalar FFmpeg na imagem de desenvolvimento, para que storage, fila e worker reais subam junto com a stack do backend.

**Technical actions:**

1. Adicionar serviço `minio` — imagem `pgsty/minio` com tag `RELEASE.*` fixada (ex.: `RELEASE.2026-08-04T00-00-00Z`), `command: server /data --console-address ":9001"`, portas `9000` (S3 API) e `9001` (console), volume nomeado para `/data`, credenciais via `MINIO_ROOT_USER`/`MINIO_ROOT_PASSWORD` iguais a `S3_ACCESS_KEY`/`S3_SECRET_KEY`, healthcheck em `/minio/health/live` (per `phase-03-videos/TD-01`)
2. Adicionar serviço `redis` — imagem `redis` com tag major fixada, porta `6379`, healthcheck `redis-cli ping` (per `phase-03-videos/TD-07`)
3. Atualizar `Dockerfile.dev` para instalar `ffmpeg` via `apt` (fornece `ffmpeg` e `ffprobe` na mesma imagem usada pela API e pelo worker) (per `phase-03-videos/TD-08`, `TD-09`)
4. Adicionar serviço `video-worker` — mesmo `build` de `nestjs-api`, mesmo bind-mount, `depends_on` `db`/`minio`/`redis` com `condition: service_healthy`, comando placeholder (`tail -f /dev/null`, igual ao `nestjs-api`) até o entrypoint existir em SI-03.9 (per `phase-03-videos/TD-08`); `nestjs-api` passa a depender de `minio` e `redis` healthy
5. Documentar em `README.md` (seção "Serviços disponíveis") as portas novas `9000`/`9001`/`6379` e o serviço `video-worker`

**Tests:** _(empty — Infra)_

**Dependencies:** SI-03.1 — as credenciais e hosts do compose reutilizam as chaves de ambiente definidas ali

**Acceptance criteria:**

- `docker compose up -d` sobe `nestjs-api`, `db`, `mailpit`, `minio`, `redis` e `video-worker`; `docker compose ps` mostra todos `running` e `minio`/`redis` `healthy`
- `docker compose exec nestjs-api ffprobe -version` e `docker compose exec video-worker ffmpeg -version` retornam a versão instalada
- De dentro do container `nestjs-api`, `http://minio:9000/minio/health/live` responde 200 e `redis:6379` aceita conexão (nomes de serviço, nunca `localhost`)
- O console do MinIO fica acessível no host em `http://localhost:9001`

---

### SI-03.3 — StorageModule: clients S3 interno/público, multipart e URLs pré-assinadas

**Description:** Encapsular todo acesso ao object storage num `StorageModule` próprio (responsabilidade única), com um client S3 interno para operações de servidor e um client público só para assinar URLs entregues ao cliente, incluindo bootstrap idempotente do bucket com a lifecycle rule de uploads abandonados.

**Technical actions:**

1. Criar `src/storage/storage.module.ts` + providers `S3_INTERNAL_CLIENT` e `S3_PUBLIC_CLIENT` — dois `S3Client` com `forcePathStyle: true`, endpoints `storage.endpoint` e `storage.publicEndpoint`, mesma região/credenciais, injetando `storageConfig.KEY` (per `phase-03-videos/TD-02`; API conforme `library-refs.md → @aws-sdk/client-s3`)
2. Criar `src/storage/storage.service.ts` — `StorageService` com: `createMultipartUpload(key, contentType)`, `presignUploadParts(key, uploadId, partCount, ttl)` (assinado com o client público, per `phase-03-videos/TD-03`), `listParts`, `completeMultipartUpload(key, uploadId, parts)` (partes ordenadas por `PartNumber`), `abortMultipartUpload`, `headObject` (retorna `ContentLength`), `putObject`, `presignGetObject(key, { client: 'public' | 'internal', ttl, contentType?, contentDisposition? })` (per `phase-03-videos/TD-09`, `TD-13`; `getSignedUrl` conforme `library-refs.md → @aws-sdk/s3-request-presigner`)
3. Implementar `StorageService.onModuleInit` — `HeadBucket`; se ausente `CreateBucket`; aplicar `PutBucketLifecycleConfiguration` com `AbortIncompleteMultipartUpload { DaysAfterInitiation: 1 }` no prefixo `videos/` (per `phase-03-videos/TD-02`, `TD-12`)
4. Criar `src/storage/storage-keys.ts` — `sourceKey(videoId)` = `videos/{videoId}/source` e `thumbnailKey(videoId)` = `videos/{videoId}/thumbnail.jpg` (única fonte das chaves, per Data Model → Storage objects)
5. Criar helper de teste `src/test/storage.ts` — bucket de teste (`S3_BUCKET` sobrescrito para `streamtube-videos-test`) e `emptyBucket()` para limpeza por suíte (per `phase-03-videos/TD-15`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `StorageModule` | Unit: compilation test | `src/storage/storage.module.spec.ts` |
| `StorageService` | Integration (MinIO real): multipart create → `PUT` em URL pré-assinada → list/complete → `headObject`; abort; bucket bootstrap idempotente + lifecycle rule; URL de GET assinada com host público | `src/storage/storage.service.integration-spec.ts` |
| `storage-keys` | Unit: formato das chaves | `src/storage/storage-keys.spec.ts` |

**Dependencies:** SI-03.1 (namespace `storage`), SI-03.2 (serviço `minio` no Compose)

**Acceptance criteria:**

- Ao iniciar a aplicação com o bucket inexistente, o bucket `S3_BUCKET` é criado; reiniciar não falha nem duplica a lifecycle rule
- Um upload multipart feito via `PUT` nas URLs pré-assinadas, seguido de `completeMultipartUpload`, resulta num objeto em `videos/{videoId}/source` cujo `ContentLength` é a soma das partes
- URLs pré-assinadas para o cliente contêm o host de `S3_PUBLIC_ENDPOINT`; URLs para o worker contêm o host interno `minio:9000`
- Uma URL de GET assinada com `contentDisposition` responde com `Content-Disposition: attachment; filename="…"`; uma requisição com `Range: bytes=0-99` responde `206` com 100 bytes
- `abortMultipartUpload` remove o upload em andamento (um `listParts` posterior falha com `NoSuchUpload`)

---

### SI-03.4 — QueueModule: BullMQ + Redis e producer do job de processamento

**Description:** Registrar a conexão BullMQ e a fila `video-processing` num `QueueModule` dedicado, expondo um producer que enfileira `process-video` com o contrato de Events/Messages, para que API e worker compartilhem exatamente a mesma definição de fila.

**Technical actions:**

1. Criar `src/queue/queue.constants.ts` — `VIDEO_PROCESSING_QUEUE = 'video-processing'`, `PROCESS_VIDEO_JOB = 'process-video'`, tipo `ProcessVideoJobData = { videoId: string }` e `PROCESS_VIDEO_JOB_OPTIONS` (`attempts: 3`, `backoff: { type: 'exponential', delay: 5000 }`, `removeOnComplete: { count: 1000 }`, `removeOnFail: { count: 5000 }`) (per Events/Messages; `phase-03-videos/TD-07`, `TD-12`)
2. Criar `src/queue/queue.module.ts` — `BullModule.forRootAsync({ imports: [ConfigModule], inject: [queueConfig.KEY], useFactory: (q) => ({ connection: { host: q.redisHost, port: q.redisPort }, prefix: q.prefix }) })` + `BullModule.registerQueue({ name: VIDEO_PROCESSING_QUEUE })`; exporta `BullModule` e o producer (per `phase-03-videos/TD-07`; API conforme `library-refs.md → @nestjs/bullmq`)
3. Criar `src/queue/video-processing.producer.ts` — `VideoProcessingProducer` com `@InjectQueue(VIDEO_PROCESSING_QUEUE)` e `enqueue(videoId)` → `queue.add(PROCESS_VIDEO_JOB, { videoId }, { ...PROCESS_VIDEO_JOB_OPTIONS, jobId: videoId })` (per `phase-03-videos/TD-08`)
4. Criar helper de teste `src/test/queue.ts` — `QUEUE_PREFIX` de teste (`bull-test`) e `obliterateQueue()` para limpeza por suíte (per `phase-03-videos/TD-15`; `queue.obliterate()` conforme `library-refs.md → bullmq`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `QueueModule` | Unit: compilation test (conexão e fila registradas) | `src/queue/queue.module.spec.ts` |
| `VideoProcessingProducer` | Integration (Redis real): job `process-video` em `waiting` com payload `{ videoId }`, `jobId = videoId` e `attempts: 3`; dois `enqueue` com o mesmo `videoId` geram um único job | `src/queue/video-processing.producer.integration-spec.ts` |

**Dependencies:** SI-03.1 (namespace `queue`), SI-03.2 (serviço `redis` no Compose)

**Acceptance criteria:**

- `enqueue(videoId)` cria na fila `video-processing` um job `process-video` com payload exatamente `{ "videoId": "<uuid>" }`
- O job é criado com `attempts: 3` e backoff exponencial
- Chamar `enqueue` duas vezes com o mesmo `videoId` resulta em um único job na fila (de-duplicação por `jobId`)
- Com `QUEUE_PREFIX=bull-test`, as chaves no Redis usam o prefixo de teste e não tocam a fila de desenvolvimento

---

### SI-03.5 — Entidade Video, migration e geração de `public_id`

**Description:** Criar a tabela `videos` ligada a `channels`, com o enum de status, as colunas de storage e de metadados do Data Model, e o gerador do identificador público único, no `VideosModule`.

**Technical actions:**

1. Criar `src/videos/entities/video.entity.ts` — `@Entity('videos')` com todas as colunas do Data Model → `Video` (nomes verbatim), enum `VideoStatus` (`draft`, `processing`, `ready`, `failed`, enum name `video_status`), `size_bytes` `bigint` com transformer para `number`, `@ManyToOne(() => Channel, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'channel_id' })` (per `phase-03-videos/TD-05`, `TD-09` Revisions)
2. Atualizar `src/channels/entities/channel.entity.ts` — `@OneToMany(() => Video, (v) => v.channel) videos` (lado inverso, sem coluna nova)
3. Gerar `src/database/migrations/<timestamp>-CreateVideos.ts` via `npm run migration:generate` — cria o tipo `video_status`, a tabela `videos`, FK `channel_id` com `ON DELETE CASCADE`, índice único em `public_id` e índice em `channel_id`; `down` remove tabela e tipo (per `.claude/rules/typeorm-migrations.md`)
4. Criar `src/videos/public-id.util.ts` — `generatePublicId()` = `crypto.randomBytes(8).toString('base64url')` (11 chars, per `phase-03-videos/TD-11`)
5. Criar `src/videos/videos.module.ts` (`TypeOrmModule.forFeature([Video])`, registrado em `AppModule`) e atualizar `src/test/create-test-data-source.ts → cleanAllTables` para apagar `videos` antes de `channels`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `Video` entity | Integration: defaults (`status = 'draft'`, timestamps), unique `public_id`, FK + cascade ao apagar o canal, enum rejeita valor inválido, `size_bytes` > 2^31 lido como `number` | `src/videos/entities/video.entity.integration-spec.ts` |
| `CreateVideos` migration | Integration: `up`/`down` aplicam e revertem tabela e tipo enum (estender o teste de migrations existente) | `src/database/migrations.integration-spec.ts` |
| `generatePublicId` | Unit: 11 chars, alfabeto base64url, valores distintos | `src/videos/public-id.util.spec.ts` |
| `VideosModule` | Unit: compilation test | `src/videos/videos.module.spec.ts` |

**Dependencies:** none — depende apenas de `Channel` (Fase 02)

**Acceptance criteria:**

- `npm run migration:run` cria a tabela `videos` e o tipo `video_status`; `migration:revert` remove ambos sem erro
- Inserir um vídeo sem `status` persiste `status = 'draft'`; inserir `status = 'published'` falha por violação do enum
- Inserir dois vídeos com o mesmo `public_id` falha por violação de unicidade
- Apagar um canal apaga os vídeos dele (`ON DELETE CASCADE`)
- Um vídeo com `size_bytes = 10737418240` é lido de volta como o número `10737418240`

---

### SI-03.6 — Endpoint POST /videos/uploads (pré-cadastro do rascunho + abertura do multipart)

**Route:** POST /videos/uploads
**Test Specs:** see `nestjs-project/specs/videos-upload-initiate.plan.md`
**Authorization:** Authenticated (vídeo criado no canal do próprio usuário)

**Description:** Iniciar o upload direto ao storage: validar tamanho e tipo declarados, pré-cadastrar o vídeo como `draft` no canal do usuário e devolver as URLs pré-assinadas de cada parte, sem que nenhum byte do arquivo passe pela API.

**Technical actions:**

1. Adicionar `ChannelsService.findByUserId(userId): Promise<Channel | null>` em `src/channels/channels.service.ts` (a resolução do canal pertence ao `ChannelsModule`, não ao módulo de vídeos); `VideosModule` importa `ChannelsModule`, `StorageModule`
2. Criar `src/videos/dto/initiate-upload.dto.ts` (`fileName`, `contentType`, `size`, `title?` conforme `#### Validation Rules — Upload initiate`) e `initiate-upload-response.dto.ts` (shape de `Response 201`), e as exceções `FileTooLargeException` (413 `FILE_TOO_LARGE`) e `UnsupportedMediaTypeException` (415 `UNSUPPORTED_MEDIA_TYPE`) em `src/videos/videos.exceptions.ts` estendendo `DomainException` (per `phase-02-auth/TD-07`)
3. Criar `src/videos/video-uploads.service.ts` — `VideoUploadsService.initiate(userId, dto)`: rejeita `size > UPLOAD_MAX_SIZE_BYTES` e `contentType` fora de `video/*` (per `phase-03-videos/TD-04`); resolve o canal; gera `id` + `public_id` (retry em violação de unicidade, per `phase-03-videos/TD-11`); `title = dto.title ?? fileName sem extensão` (per `phase-03-videos/TD-05` Revisions); chama `createMultipartUpload(sourceKey(id))`; persiste o `Video` `draft` com `upload_id`; devolve `presignUploadParts` com `N = ceil(size / partSize)` (per `phase-03-videos/TD-03`). Se a persistência falhar após o `CreateMultipartUpload`, aborta o multipart
4. Criar `src/videos/videos.controller.ts` — `@Controller('videos')`, `@Post('uploads')` `@HttpCode(201)` com `@CurrentUser()` (`sub`), chamando `VideoUploadsService.initiate`; decorators `@ApiOperation`, `@ApiBearerAuth`, `@ApiCreatedResponse`, `@ApiResponse` para 400/401/413/415 (per `openapi-docs-nestjs/TD-01` Revisions)
5. Registrar `VideoUploadsService` e `VideosController` em `VideosModule`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoUploadsService.initiate` | Unit: rejeita size acima do limite e content-type não-vídeo; fallback do título; contagem de partes `ceil(size/partSize)`; retry de `public_id` em colisão; aborta o multipart quando o save falha (repo/storage mockados) | `src/videos/video-uploads.service.spec.ts` |
| `VideoUploadsService.initiate` | Integration (DB + MinIO reais): persiste `draft` com `upload_id`, `source_key`, `mime_type`, `size_bytes`, `original_filename` no canal do usuário; multipart existe no MinIO | `src/videos/video-uploads.service.integration-spec.ts` |
| `ChannelsService.findByUserId` | Integration: encontra o canal do usuário; `null` para usuário sem canal | `src/channels/channels.service.integration-spec.ts` (estender) |

**Dependencies:** SI-03.3 (StorageService), SI-03.5 (entidade `Video` e `generatePublicId`)

**Acceptance criteria:**

- `POST /videos/uploads` com `{ fileName: "aula.mp4", contentType: "video/mp4", size: 157286400 }` retorna `201` com `videoId`, `publicId` (11 chars), `status: "draft"`, `uploadId`, `partSize: 67108864`, 3 entradas em `parts` e `expiresAt`
- Após o `201`, existe uma linha em `videos` com `status = 'draft'`, `title = 'aula'`, `channel_id` = canal do usuário autenticado
- `POST /videos/uploads` com `size: 10737418241` retorna `413` com `error: "FILE_TOO_LARGE"`; com `size: 10737418240` retorna `201` com 160 partes
- `POST /videos/uploads` com `contentType: "image/png"` retorna `415` com `error: "UNSUPPORTED_MEDIA_TYPE"`
- `POST /videos/uploads` sem `fileName` retorna `400` com `error: "VALIDATION_ERROR"`; sem token retorna `401`
- As URLs em `parts[].url` apontam para o host de `S3_PUBLIC_ENDPOINT` e aceitam `PUT` sem cabeçalho de autenticação

---

### SI-03.7 — Endpoints POST /videos/:id/uploads/complete e DELETE /videos/:id/uploads

**Route:** POST /videos/:id/uploads/complete, DELETE /videos/:id/uploads
**Test Specs:** see `nestjs-project/specs/videos-upload-complete-abort.plan.md`
**Authorization:** Owner (non-owner → 404)

**Description:** Fechar o ciclo do upload: concluir o multipart, conferir o objeto, mudar o vídeo de `draft` para `processing` e enfileirar o processamento automático — ou cancelar o upload abortando o multipart e removendo o rascunho.

**Technical actions:**

1. Adicionar em `src/videos/videos.exceptions.ts`: `VideoNotFoundException` (404 `VIDEO_NOT_FOUND`), `InvalidVideoStateException` (409 `INVALID_VIDEO_STATE`), `UploadIncompleteException` (409 `UPLOAD_INCOMPLETE`) (per Error Catalog)
2. Implementar `VideoUploadsService.complete(userId, id)`: carrega o vídeo do canal do usuário (senão `VideoNotFoundException`); exige `status = 'draft'`; `listParts` (zero partes → aborta multipart, apaga o draft, `UploadIncompleteException`); `completeMultipartUpload` com os ETags do `listParts`; `headObject` — `ContentLength ≠ size_bytes` → apaga objeto + draft, `UploadIncompleteException` (per `phase-03-videos/TD-03`, `TD-04`, `TD-06`)
3. No mesmo `complete`: `UPDATE videos SET status = 'processing', upload_id = NULL WHERE id = :id AND status = 'draft'` (0 linhas afetadas → `InvalidVideoStateException`, per `phase-03-videos/TD-05`) e só então `VideoProcessingProducer.enqueue(id)` (per `phase-03-videos/TD-06`, Events/Messages); `VideosModule` importa `QueueModule`
4. Implementar `VideoUploadsService.abort(userId, id)`: mesmo carregamento/ownership; exige `draft`; `abortMultipartUpload`; apaga a linha `draft` (per `phase-03-videos/TD-03`, API Contracts → `DELETE /videos/:id/uploads`)
5. Adicionar ao `VideosController`: `@Post(':id/uploads/complete')` `@HttpCode(202)` e `@Delete(':id/uploads')` `@HttpCode(204)`, ambos com `ParseUUIDPipe` e decorators OpenAPI para 202/204/400/401/404/409

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoUploadsService.complete` / `abort` | Unit: ramos not-found, estado inválido, zero partes, tamanho divergente, enqueue só após o update condicional (mocks) | `src/videos/video-uploads.service.spec.ts` (estender) |
| `VideoUploadsService.complete` / `abort` | Integration (DB + MinIO + Redis reais): partes enviadas via URL pré-assinada → complete → `status = 'processing'`, `upload_id` nulo, objeto em `source_key`, job `process-video` na fila; abort remove draft e multipart | `src/videos/video-uploads.service.integration-spec.ts` (estender) |

**Dependencies:** SI-03.4 (VideoProcessingProducer), SI-03.6 (fluxo de initiate e `VideoUploadsService`)

**Acceptance criteria:**

- Após enviar todas as partes, `POST /videos/:id/uploads/complete` retorna `202` com `{ videoId, publicId, status: "processing" }`; a linha fica com `status = 'processing'` e `upload_id` nulo
- Um `complete` bem-sucedido faz aparecer na fila `video-processing` um job `process-video` com `{ "videoId": "<id>" }`
- Repetir `POST /videos/:id/uploads/complete` no mesmo vídeo retorna `409` com `error: "INVALID_VIDEO_STATE"` e não cria um segundo job
- `complete` sem nenhuma parte enviada retorna `409` com `error: "UPLOAD_INCOMPLETE"` e o rascunho deixa de existir
- `complete` ou `DELETE /videos/:id/uploads` chamado por outro usuário retorna `404` com `error: "VIDEO_NOT_FOUND"`
- `DELETE /videos/:id/uploads` num `draft` retorna `204`, remove a linha e o multipart; num vídeo `processing` retorna `409` `INVALID_VIDEO_STATE`
- `POST /videos/not-a-uuid/uploads/complete` retorna `400` com `error: "VALIDATION_ERROR"`

---

### SI-03.8 — MediaModule: wrapper de ffprobe/ffmpeg (metadados e thumbnail)

**Description:** Isolar a integração com FFmpeg num `MediaModule` com um wrapper tipado sobre `child_process.spawn`, que extrai duração/metadados via ffprobe e um frame JPEG via ffmpeg lendo a origem por URL HTTP, sem copiar o arquivo inteiro.

**Technical actions:**

1. Criar `src/media/run-process.ts` — helper que executa um binário com `spawn` (sem shell, argumentos em array), coleta `stdout` como `Buffer`, `stderr` truncado, aplica timeout configurável e rejeita com `MediaProcessError { exitCode, stderr }` quando o processo sai com código ≠ 0 (per `phase-03-videos/TD-09`)
2. Criar `src/media/media-probe.service.ts` — `probe(url)`: `ffprobe -v error -print_format json -show_format -show_streams <url>`; mapeia para `{ durationSeconds, width, height, videoCodec, audioCodec, sizeBytes, metadata: { format, streams } }` usando o primeiro stream de vídeo/áudio; sem stream de vídeo → `MediaSourceUnreadableError` (per `phase-03-videos/TD-09` Revisions)
3. Criar `src/media/thumbnail.service.ts` — `extractFrame(url, durationSeconds)`: seek em `min(duration × 0.1, duration − 0.1)` (0 para clipes muito curtos) com `-ss` antes de `-i`, `-frames:v 1 -vf scale='min(1280,iw)':-2 -f image2 -c:v mjpeg pipe:1`; retorna o `Buffer` JPEG (per `phase-03-videos/TD-10`)
4. Criar `src/media/media.module.ts` exportando os dois serviços, e helper de teste `src/test/video-fixture.ts` que gera um MP4 curto com `ffmpeg -f lavfi -i testsrc=duration=3:size=640x360:rate=25 -f lavfi -i sine=duration=3 …` em diretório temporário (per `phase-03-videos/TD-15`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `MediaProbeService` | Integration (ffprobe real + MinIO): fixture enviada ao MinIO e lida via URL pré-assinada → duração ≈ 3 s, 640×360, `h264`/`aac`; arquivo não-vídeo → `MediaSourceUnreadableError` | `src/media/media-probe.service.integration-spec.ts` |
| `ThumbnailService` | Integration (ffmpeg real): retorna JPEG válido (magic bytes `FF D8`), largura ≤ 1280; vídeo de 0,5 s usa seek 0 | `src/media/thumbnail.service.integration-spec.ts` |
| `runProcess` | Unit: exit ≠ 0 rejeita com `exitCode`/`stderr`; timeout encerra o processo | `src/media/run-process.spec.ts` |

**Dependencies:** SI-03.2 (FFmpeg na imagem), SI-03.3 (URLs pré-assinadas de leitura)

**Acceptance criteria:**

- Para a fixture de 3 s 640×360 com áudio, `probe` retorna `durationSeconds` entre 2,9 e 3,1, `width = 640`, `height = 360`, `videoCodec = 'h264'`, `audioCodec = 'aac'` e `metadata.format` + `metadata.streams` preenchidos
- Para um arquivo de texto renomeado como `.mp4`, `probe` falha com `MediaSourceUnreadableError`
- `extractFrame` devolve um JPEG válido (começa com `FF D8`) com largura ≤ 1280 px
- `probe` e `extractFrame` funcionam lendo a origem por URL HTTP pré-assinada do MinIO, sem baixar o arquivo para disco

---

### SI-03.9 — Video worker: entrypoint, WorkerModule e consumer `process-video`

**Description:** Entregar o worker de vídeo como processo/container separado que consome `process-video`, extrai metadados, gera e grava o thumbnail e leva o vídeo a `ready` — ou a `failed` com o motivo — refletindo o ciclo de status no banco.

**Technical actions:**

1. Criar `src/worker/worker.module.ts` — `ConfigModule` (mesmos namespaces + `envValidationSchema`), `TypeOrmModule.forRootAsync` com `databaseConfig` (convenção herdada da Fase 01), `TypeOrmModule.forFeature([Video])`, `StorageModule`, `QueueModule`, `MediaModule` e o consumer; **não** importa controllers nem `AuthModule` (per `phase-03-videos/TD-08`)
2. Criar `src/worker.ts` — `NestFactory.createApplicationContext(WorkerModule)` + `enableShutdownHooks()`; adicionar scripts `worker:dev` (watch) e `worker:start` em `package.json`; trocar o comando do serviço `video-worker` no `compose.yaml` para `npm run worker:dev` (per `phase-03-videos/TD-08`)
3. Criar `src/worker/video-processing.consumer.ts` — `@Processor(VIDEO_PROCESSING_QUEUE) extends WorkerHost`; `process(job)` segue Events/Messages → Processing passos 1–4: ignora vídeo fora de `processing`; presign GET **interno** da `source_key`; `MediaProbeService.probe`; `ThumbnailService.extractFrame` + `StorageService.putObject(thumbnailKey(id), jpeg, 'image/jpeg')`; update condicional para `ready` com metadados, `thumbnail_key`, `processed_at` (per `phase-03-videos/TD-05`, `TD-09`, `TD-10`)
4. Mapear erros: `MediaSourceUnreadableError` → `UnrecoverableError('SOURCE_UNREADABLE')`; falha do ffmpeg na extração → `UnrecoverableError('THUMBNAIL_FAILED')`; demais erros propagam (retry) (per `phase-03-videos/TD-12`)
5. `@OnWorkerEvent('failed')`: quando o job é `UnrecoverableError` ou `attemptsMade >= attempts`, `UPDATE … SET status = 'failed', failure_reason, processed_at WHERE id = :videoId AND status = 'processing'` com `failure_reason` = código do erro irrecuperável ou `PROCESSING_FAILED` (per Error Catalog → Processing failure reasons)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoProcessingConsumer` | Unit: idempotência (vídeo fora de `processing` não é tocado), mapeamento de erros para `UnrecoverableError`, decisão de marcar `failed` no evento `failed` só na última tentativa (mocks) | `src/worker/video-processing.consumer.spec.ts` |
| `VideoProcessingConsumer` | Integration (DB + MinIO + Redis + ffmpeg reais, worker in-process): fixture → `ready` com metadados e `thumbnail.jpg` no MinIO; arquivo não-vídeo → `failed` / `SOURCE_UNREADABLE` sem retries | `src/worker/video-processing.consumer.integration-spec.ts` |
| `WorkerModule` | Unit: compilation test (sem controllers HTTP) | `src/worker/worker.module.spec.ts` |

**Dependencies:** SI-03.4 (fila), SI-03.5 (entidade), SI-03.8 (MediaModule)

**Acceptance criteria:**

- Com `docker compose up -d`, o container `video-worker` executa `src/worker.ts`, conecta ao Redis e fica consumindo `video-processing` sem expor porta HTTP
- Um job `process-video` de um vídeo `processing` válido leva a linha a `status = 'ready'` com `duration_seconds`, `width`, `height`, `video_codec`, `metadata` e `processed_at` preenchidos
- Após o sucesso, existe `videos/{id}/thumbnail.jpg` no bucket e `thumbnail_key` aponta para ele
- Um job para uma origem que não é vídeo leva a `status = 'failed'`, `failure_reason = 'SOURCE_UNREADABLE'`, em uma única tentativa
- Um erro transitório na primeira tentativa (ex.: storage indisponível) é retentado; o vídeo só vai a `failed` com `PROCESSING_FAILED` depois da terceira tentativa
- Reentregar um job de um vídeo já `ready` não altera a linha nem o thumbnail

---

### SI-03.10 — Endpoint GET /videos/:publicId (URL única + status e metadados)

**Route:** GET /videos/:publicId
**Test Specs:** see `nestjs-project/specs/videos-get.plan.md`
**Authorization:** Owner (non-owner → 404)

**Description:** Expor o vídeo pela sua URL única baseada em `public_id`, devolvendo status de processamento, metadados extraídos e a URL do thumbnail, para que o dono acompanhe o ciclo `draft → processing → ready | failed`.

**Technical actions:**

1. Criar `src/videos/videos.service.ts` — `VideosService.findOwnedByPublicId(userId, publicId)`: busca por `public_id` + `channel_id` do canal do usuário; ausente ou de outro canal → `VideoNotFoundException` (per `phase-03-videos/TD-11`, `TD-14`)
2. Criar `src/videos/dto/video-response.dto.ts` com o shape de `GET /videos/:publicId → Response 200` e o mapper entidade → DTO (`thumbnailUrl` = `presignGetObject(thumbnail_key, { client: 'public', ttl: PLAYBACK_URL_TTL_SECONDS })` quando `thumbnail_key` existe, senão `null`)
3. Adicionar `@Get(':publicId')` ao `VideosController` com decorators OpenAPI (`@ApiOkResponse`, 401, 404)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.findOwnedByPublicId` | Integration (DB real): encontra o vídeo do dono; vídeo de outro canal e `public_id` inexistente → `VideoNotFoundException` | `src/videos/videos.service.integration-spec.ts` |
| mapper `toVideoResponse` | Unit: `thumbnailUrl` nulo sem `thumbnail_key`; campos nulos de metadados preservados como `null` | `src/videos/dto/video-response.dto.spec.ts` |

**Dependencies:** SI-03.6 (controller e VideosModule), SI-03.3 (presign de leitura)

**Acceptance criteria:**

- `GET /videos/:publicId` do dono retorna `200` com `publicId`, `title`, `status` e os campos de metadados do Response 200
- Para um vídeo `ready`, a resposta traz `durationSeconds`, `width`, `height` e um `thumbnailUrl` que responde `200` com `Content-Type: image/jpeg`
- Para um vídeo `draft` ou `processing`, `durationSeconds` e `thumbnailUrl` são `null`
- Para um vídeo `failed`, `failureReason` traz o código persistido (ex.: `"SOURCE_UNREADABLE"`)
- `GET /videos/:publicId` de outro usuário, ou com `publicId` inexistente, retorna `404` com `error: "VIDEO_NOT_FOUND"`; sem token retorna `401`

---

### SI-03.11 — Endpoints GET /videos/:publicId/stream e GET /videos/:publicId/download

**Route:** GET /videos/:publicId/stream, GET /videos/:publicId/download
**Test Specs:** see `nestjs-project/specs/videos-playback.plan.md`
**Authorization:** Owner, apenas `ready` (non-owner → 404; não pronto → 409)

**Description:** Entregar reprodução por streaming e download redirecionando para URLs pré-assinadas de vida curta, para que o storage atenda `Range`/`206` diretamente e nenhum byte de vídeo passe pela API.

**Technical actions:**

1. Adicionar `VideoNotReadyException` (409 `VIDEO_NOT_READY`) em `src/videos/videos.exceptions.ts`
2. Implementar `VideosService.getPlaybackUrl(userId, publicId, mode: 'stream' | 'download')`: reutiliza `findOwnedByPublicId`; exige `status = 'ready'`; `presignGetObject(source_key, { client: 'public', ttl: PLAYBACK_URL_TTL_SECONDS, contentType: mime_type })` para `stream` e, para `download`, `contentDisposition` = `attachment; filename="<original_filename>"` com `filename*=UTF-8''…` quando não-ASCII (per `phase-03-videos/TD-13`, `TD-14`)
3. Adicionar `@Get(':publicId/stream')` e `@Get(':publicId/download')` ao `VideosController` respondendo `302` com `Location` = URL assinada e `Cache-Control: no-store` (via `@Res({ passthrough: true })` ou `@Redirect` dinâmico), com decorators OpenAPI (302/401/404/409)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.getPlaybackUrl` | Unit: ramos `ready`/não-pronto/não-dono; `contentDisposition` só no modo `download`; codificação RFC 6266 de nome não-ASCII (mocks) | `src/videos/videos.service.spec.ts` |
| `VideosService.getPlaybackUrl` | Integration (DB + MinIO reais): URL de stream responde `206` a `Range: bytes=0-1023`; URL de download responde com `Content-Disposition: attachment` | `src/videos/videos.service.integration-spec.ts` (estender) |

**Dependencies:** SI-03.10 (`findOwnedByPublicId`), SI-03.3 (presign com overrides de resposta)

**Acceptance criteria:**

- `GET /videos/:publicId/stream` de um vídeo `ready` do dono retorna `302` com `Location` no host de `S3_PUBLIC_ENDPOINT` e `Cache-Control: no-store`
- Seguir o `Location` de stream com `Range: bytes=0-1023` retorna `206` com `Content-Range: bytes 0-1023/<size_bytes>` e 1024 bytes (reprodução sem download completo)
- `GET /videos/:publicId/download` retorna `302`; seguir o `Location` retorna `200` com `Content-Disposition: attachment; filename="<original_filename>"` e o arquivo inteiro
- `stream`/`download` de um vídeo `processing` ou `failed` do dono retorna `409` com `error: "VIDEO_NOT_READY"`
- `stream`/`download` por outro usuário retorna `404` com `error: "VIDEO_NOT_FOUND"`; sem token retorna `401`

---

### SI-03.12 — Teste ponta a ponta do pipeline: upload → processamento → streaming

**Description:** Provar com a infraestrutura real do Compose que o fluxo inteiro funciona encadeado — pré-cadastro, upload direto em partes, conclusão, consumo pelo worker, `ready` no banco, thumbnail e streaming com `206` — exercitando API, MinIO, Redis e FFmpeg juntos.

**Technical actions:**

1. Criar `test/videos-pipeline.e2e-spec.ts` — sobe `AppModule` (reproduzindo `ValidationPipe` + filtros globais de `main.ts`) e, no mesmo processo, `WorkerModule` via `createApplicationContext`, com `S3_BUCKET`, `QUEUE_PREFIX` de teste (per `phase-03-videos/TD-15`)
2. Fluxo feliz: registrar + confirmar + logar usuário (helpers do e2e de auth); gerar fixture com `src/test/video-fixture.ts` dimensionada para 2 partes com `UPLOAD_PART_SIZE_BYTES` mínimo de 5 MiB; `POST /videos/uploads` → `PUT` de cada parte nas URLs → `complete` → aguardar (polling de `GET /videos/:publicId` com timeout) até `ready`; seguir `Location` de `stream` com `Range` e de `download`
3. Fluxo de falha: upload de um arquivo não-vídeo com `contentType: video/mp4` → `complete` → aguardar `failed` com `failureReason: "SOURCE_UNREADABLE"`
4. Limpeza por suíte: `cleanAllTables`, `emptyBucket()`, `obliterateQueue()`; `afterAll` fecha app e worker (per `testing-guide-nestjs-project` gotchas)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| Pipeline upload → worker → stream | E2E (supertest + MinIO + Redis + ffmpeg reais) | `test/videos-pipeline.e2e-spec.ts` |

**Dependencies:** SI-03.7 (complete/enqueue), SI-03.9 (worker), SI-03.10 (GET de status), SI-03.11 (stream/download)

**Acceptance criteria:**

- Um vídeo enviado em 2 partes direto ao MinIO, após `complete`, chega a `status: "ready"` sem nenhuma chamada adicional do cliente (processamento automático)
- O vídeo `ready` tem `durationSeconds` e dimensões compatíveis com a fixture e um `thumbnailUrl` que retorna uma imagem JPEG
- A URL de stream do vídeo `ready` responde `206 Partial Content` a uma requisição `Range`, e a de download entrega o arquivo com `Content-Disposition: attachment`
- Um arquivo que não é vídeo termina em `status: "failed"` com `failureReason: "SOURCE_UNREADABLE"`
- Dois uploads concorrentes do mesmo usuário recebem `publicId` distintos e ambos chegam a `ready`

---

### SI-03.13 — Documentação: guia de testes, OpenAPI exportado e CLAUDE.md com a seção de vídeos

**Description:** Alinhar a documentação de IA e de testes ao estado real do código da fase — guia de testes com storage/fila reais, `openapi.json` com os endpoints de vídeo e CLAUDE.md descrevendo módulo, endpoints, fila/worker e storage — sem citar arquivos ou comportamentos inexistentes.

**Technical actions:**

1. Atualizar `.claude/skills/testing-guide-nestjs-project/references/external-systems.md` — "Object Storage" passa a "Real (Docker MinIO)" com bucket de teste + `emptyBucket()`; "Message Queue" passa a BullMQ + Redis com `QUEUE_PREFIX` de teste + `obliterate()`; e a linha "Service with side-effect dep (email, storage)" do checklist em `SKILL.md` (per `phase-03-videos/TD-15` Revisions)
2. Rodar `npm run openapi:export` e commitar o `openapi.json` regenerado com os 6 endpoints de vídeo (per `openapi-docs-nestjs/TD-02`)
3. Atualizar `nestjs-project/CLAUDE.md` — serviços `minio`/`redis`/`video-worker` e readiness checks, comandos `worker:dev`/`worker:start`, módulos `videos`/`storage`/`queue`/`media`/`worker`, regra "testes de integração usam MinIO/Redis reais com bucket/prefixo de teste"
4. Atualizar `CLAUDE.md` da raiz — seção "Videos" (endpoints, ciclo de status, fila `video-processing`, worker, storage S3/MinIO com endpoint interno vs público) e substituir "Message Queue (TBD)" por BullMQ + Redis; ajustar `docs/diagrams/software-arch.mermaid` (`ContainerQueue` "TBD" → "BullMQ + Redis")

**Tests:** _(empty — documentação; verificada pelos ACs e pelo `openapi-export.integration-spec.ts` existente)_

**Dependencies:** SI-03.12 (documentar só o que já está implementado e verde)

**Acceptance criteria:**

- `openapi.json` contém `POST /videos/uploads`, `POST /videos/{id}/uploads/complete`, `DELETE /videos/{id}/uploads`, `GET /videos/{publicId}`, `GET /videos/{publicId}/stream` e `GET /videos/{publicId}/download` com respostas de erro documentadas
- O teste existente de export do OpenAPI continua passando com o arquivo regenerado
- Todo arquivo, comando e serviço citado na seção de vídeos dos dois CLAUDE.md existe no repositório (`compose.yaml`, `src/worker.ts`, scripts do `package.json`)
- O guia de testes não recomenda mais filesystem local para storage nem fila "TBD"

---

## Technical Specifications

### Data Model

#### Video

| Column | Type | Constraints | Notes |
|--------|------|-------------|-------|
| id | uuid | PK, generated | Internal identity; returned as `videoId` by the upload handshake; used in storage keys |
| public_id | varchar(11) | unique, not null | 11-char base64url from `crypto.randomBytes(8)`; regenerated and retried on unique violation (per `phase-03-videos/TD-11`) |
| channel_id | uuid | FK → channels.id, not null, `ON DELETE CASCADE` | Owning channel — the caller's channel at pre-registration |
| title | varchar(255) | not null | Optional `title` from the initiate request; fallback = `fileName` without extension (per `phase-03-videos/TD-05` Revisions) |
| original_filename | varchar(255) | not null | `fileName` from the initiate request; used in the download `Content-Disposition` (per `phase-03-videos/TD-13`) |
| status | enum `video_status` | not null, default `'draft'`, values: `'draft'`, `'processing'`, `'ready'`, `'failed'` | PostgreSQL enum type; transitions guarded by conditional `UPDATE … WHERE status = …` (per `phase-03-videos/TD-05`) |
| mime_type | varchar(127) | not null | Declared `contentType` at initiate (must match `video/*`, per `phase-03-videos/TD-04`) |
| size_bytes | bigint | not null | Declared `size` at initiate; verified against `HeadObject.ContentLength` at completion (per `phase-03-videos/TD-04`). Mapped to `number` via a column transformer (10 GiB < 2^53) |
| source_key | varchar(512) | not null | `videos/{id}/source` (per `phase-03-videos/TD-02`) |
| upload_id | varchar(1024) | nullable | S3 multipart `UploadId` while `status = 'draft'`; cleared after `CompleteMultipartUpload` (per `phase-03-videos/TD-03`) |
| thumbnail_key | varchar(512) | nullable | `videos/{id}/thumbnail.jpg`, set by the worker on success (per `phase-03-videos/TD-02`, `TD-10`) |
| duration_seconds | numeric(10,3) | nullable | From ffprobe `format.duration` (per `phase-03-videos/TD-09` Revisions) |
| width | integer | nullable | First video stream width |
| height | integer | nullable | First video stream height |
| video_codec | varchar(64) | nullable | First video stream `codec_name` |
| audio_codec | varchar(64) | nullable | First audio stream `codec_name`; null when the file has no audio |
| metadata | jsonb | nullable | ffprobe summary (`format` + `streams`) (per `phase-03-videos/TD-09` Revisions) |
| failure_reason | varchar(64) | nullable | Persisted processing failure code (see Error Catalog → Processing failure reasons) (per `phase-03-videos/TD-12`) |
| processed_at | timestamp | nullable | Set when the worker moves the video to `ready` or `failed` |
| created_at | timestamp | not null, auto-generated | `@CreateDateColumn` |
| updated_at | timestamp | not null, auto-generated | `@UpdateDateColumn` |

**Relations:** Video → Channel (many-to-one, via `channel_id`); Channel → Video (one-to-many)
**Indexes:** `(public_id)` — unique, `(channel_id)` — FK lookups
**Status lifecycle (per `phase-03-videos/TD-05`):** `draft` (created at `POST /videos/uploads`) → `processing` (set at `POST /videos/:id/uploads/complete`, job enqueued) → `ready` | `failed` (set by the worker). No other transitions. Publication/visibility is out of scope (Fase 04).

#### Storage objects (non-relational, per `phase-03-videos/TD-02`)

| Key | Written by | Content |
|-----|-----------|---------|
| `videos/{videoId}/source` | Client (presigned multipart parts) → completed by the API | Original uploaded video file |
| `videos/{videoId}/thumbnail.jpg` | Video worker | JPEG frame at 10% of duration, ≤1280px wide (per `phase-03-videos/TD-10`) |

Single private bucket `S3_BUCKET`, created idempotently at API boot with a lifecycle rule `AbortIncompleteMultipartUpload` after 1 day on prefix `videos/` (per `phase-03-videos/TD-02`, `TD-12`).

### API Contracts

All endpoints require `Authorization: Bearer <access_token>` (global JWT guard, `phase-02-auth/TD-02`); none is `@Public()`. Video JSON fields use the camelCase names fixed by `phase-03-videos/TD-03`/`TD-05`. Errors use the inherited envelope `{ statusCode, error, message }` (`phase-02-auth/TD-07`). Every endpoint is documented with explicit `@nestjs/swagger` decorators and exported to `openapi.json` (`openapi-docs-nestjs/TD-01`, `TD-02`).

#### POST /videos/uploads (SI-03.6)

Starts an upload: pre-registers the video as `draft` and opens an S3 multipart upload (per `phase-03-videos/TD-03`, `TD-05`).

**Request headers:**
- Content-Type: application/json
- Authorization: Bearer access token

**Request body:**
- fileName: string, required — 1–255 characters
- contentType: string, required — must match `video/*` (per `phase-03-videos/TD-04`)
- size: integer, required — bytes, ≥ 1 and ≤ `UPLOAD_MAX_SIZE_BYTES` (10 GiB = 10737418240) (per `phase-03-videos/TD-04`)
- title: string, optional — 1–255 characters; when absent the title is `fileName` without extension (per `phase-03-videos/TD-05` Revisions)

**Response 201:**
- videoId: string (uuid)
- publicId: string (11 chars)
- status: `"draft"`
- uploadId: string — S3 multipart `UploadId`
- partSize: integer — `UPLOAD_PART_SIZE_BYTES` (64 MiB); the last part may be smaller
- parts: array of `{ partNumber: integer (1..N), url: string }` — one presigned `UploadPart` URL per part, `N = ceil(size / partSize)`, signed with the public S3 endpoint (per `phase-03-videos/TD-02`), valid for `UPLOAD_URL_TTL_SECONDS`
- expiresAt: string (ISO-8601) — expiry of the part URLs

Client contract: `PUT` each part's bytes to its `url` (no auth header; `Content-Length` = part length), then call `POST /videos/:id/uploads/complete`. The client does not need to read or send ETags (per `phase-03-videos/TD-03`).

**Error responses:**
- 400 VALIDATION_ERROR: body fails validation (missing/empty fields, non-integer size)
- 401 Unauthorized: missing or invalid access token
- 413 FILE_TOO_LARGE: `size` > `UPLOAD_MAX_SIZE_BYTES`
- 415 UNSUPPORTED_MEDIA_TYPE: `contentType` does not match `video/*`

---

#### POST /videos/:id/uploads/complete (SI-03.7)

Completes the multipart upload, verifies the object, transitions `draft → processing` and enqueues the processing job (per `phase-03-videos/TD-06`).

**Request headers:**
- Authorization: Bearer access token

**Request path parameters:**
- id: string (uuid), required — the `videoId` returned by `POST /videos/uploads`

**Response 202:**
- videoId: string (uuid)
- publicId: string
- status: `"processing"`

**Error responses:**
- 400 VALIDATION_ERROR: `id` is not a uuid
- 401 Unauthorized: missing or invalid access token
- 404 VIDEO_NOT_FOUND: no video with this id, or it belongs to another user's channel
- 409 INVALID_VIDEO_STATE: video `status` is not `draft`
- 409 UPLOAD_INCOMPLETE: no uploaded parts, or the completed object size differs from the declared `size` (the multipart is aborted and the draft row deleted)

---

#### DELETE /videos/:id/uploads (SI-03.7)

Cancels an in-progress upload: aborts the S3 multipart upload (per `phase-03-videos/TD-03` — "An abort endpoint calls `AbortMultipartUpload`") and deletes the `draft` row _(plan choice: `TD-05` defines no cancelled state, so a cancelled pre-registration is removed rather than left as an orphan `draft`)_.

**Request headers:**
- Authorization: Bearer access token

**Request path parameters:**
- id: string (uuid), required

**Response 204:** No content.

**Error responses:**
- 400 VALIDATION_ERROR: `id` is not a uuid
- 401 Unauthorized: missing or invalid access token
- 404 VIDEO_NOT_FOUND: no video with this id, or not owned by the caller
- 409 INVALID_VIDEO_STATE: video `status` is not `draft`

---

#### GET /videos/:publicId (SI-03.10)

Returns the video identified by its unique public id, including processing status and extracted metadata (per `phase-03-videos/TD-11`, `TD-05`, `TD-09`).

**Request headers:**
- Authorization: Bearer access token

**Request path parameters:**
- publicId: string, required — 11 characters

**Response 200:**
- videoId: string (uuid)
- publicId: string
- title: string
- originalFilename: string
- status: `"draft" | "processing" | "ready" | "failed"`
- mimeType: string
- sizeBytes: integer
- durationSeconds: number | null
- width: integer | null
- height: integer | null
- videoCodec: string | null
- audioCodec: string | null
- failureReason: string | null
- thumbnailUrl: string | null — presigned GET URL for the thumbnail when `thumbnail_key` is set, else null
- createdAt: string (ISO-8601)
- processedAt: string (ISO-8601) | null

**Error responses:**
- 401 Unauthorized: missing or invalid access token
- 404 VIDEO_NOT_FOUND: no video with this public id, or not owned by the caller (per `phase-03-videos/TD-14`)

---

#### GET /videos/:publicId/stream (SI-03.11)

Redirects to a short-lived presigned GET URL for inline playback; the storage serves `Range` requests with `206 Partial Content` (per `phase-03-videos/TD-13`).

**Request headers:**
- Authorization: Bearer access token

**Request path parameters:**
- publicId: string, required

**Response 302:**
- Location: presigned `GetObject` URL for `source_key`, signed with the public S3 endpoint, `ResponseContentType` = `mime_type`, valid for `PLAYBACK_URL_TTL_SECONDS` (env-configurable TTL, default 3600 s — `TD-13`: "TTL must exceed typical viewing session")
- Cache-Control: no-store

**Error responses:**
- 401 Unauthorized: missing or invalid access token
- 404 VIDEO_NOT_FOUND: no video with this public id, or not owned by the caller (per `phase-03-videos/TD-14`)
- 409 VIDEO_NOT_READY: owner request while `status` ≠ `ready` (per `phase-03-videos/TD-14`)

---

#### GET /videos/:publicId/download (SI-03.11)

Redirects to a short-lived presigned GET URL that forces a file download (per `phase-03-videos/TD-13`).

**Request headers:**
- Authorization: Bearer access token

**Request path parameters:**
- publicId: string, required

**Response 302:**
- Location: presigned `GetObject` URL for `source_key` with `ResponseContentDisposition` = `attachment; filename="{original_filename}"` (RFC 6266 `filename*` UTF-8 form when non-ASCII), valid for `PLAYBACK_URL_TTL_SECONDS`
- Cache-Control: no-store

**Error responses:**
- 401 Unauthorized: missing or invalid access token
- 404 VIDEO_NOT_FOUND: no video with this public id, or not owned by the caller
- 409 VIDEO_NOT_READY: owner request while `status` ≠ `ready`

---

#### Validation Rules — Upload initiate

- `fileName`: required, string, 1–255 characters
- `contentType`: required, string; `video/*` checked in the service (domain error `UNSUPPORTED_MEDIA_TYPE`) so the 415 contract is independent of `ValidationPipe`
- `size`: required, integer ≥ 1; upper bound checked in the service against `UPLOAD_MAX_SIZE_BYTES` (domain error `FILE_TOO_LARGE`) because the limit is env-configured (per `phase-03-videos/TD-04`)
- `title`: optional, string, 1–255 characters
- `:id` path params: `ParseUUIDPipe`; `:publicId` path params: string length 11

### Authorization Matrix

| Endpoint | Anonymous | Authenticated (non-owner) | Owner | Notes |
|----------|-----------|---------------------------|-------|-------|
| POST /videos/uploads | ✗ | ✓ | — | Video is created in the caller's own channel |
| POST /videos/:id/uploads/complete | ✗ | ✗ (404) | ✓ | Only while `draft` |
| DELETE /videos/:id/uploads | ✗ | ✗ (404) | ✓ | Only while `draft` |
| GET /videos/:publicId | ✗ | ✗ (404) | ✓ | Any status (owner polls processing status) |
| GET /videos/:publicId/stream | ✗ | ✗ (404) | ✓ | Only when `ready` (409 otherwise) (per `phase-03-videos/TD-14`) |
| GET /videos/:publicId/download | ✗ | ✗ (404) | ✓ | Only when `ready` (409 otherwise) (per `phase-03-videos/TD-14`) |

Ownership = `video.channel_id` equals the caller's channel id (resolved from the JWT `sub` (user id) through the 1:1 user→channel relation). Non-owners receive `404 VIDEO_NOT_FOUND` (not 403) to avoid revealing existence (per `phase-03-videos/TD-14`). Anonymous access to playback is deferred to Fase 04/05.

### Error Catalog

Error response format inherited from `phase-02-auth` (`{ statusCode, error, message }`; `error` carries the domain code, `VALIDATION_ERROR` for `ValidationPipe` failures).

| Code | HTTP | Message | Trigger |
|------|------|---------|---------|
| FILE_TOO_LARGE | 413 | File exceeds the maximum upload size | POST /videos/uploads with `size` > `UPLOAD_MAX_SIZE_BYTES` |
| UNSUPPORTED_MEDIA_TYPE | 415 | Only video files are accepted | POST /videos/uploads with `contentType` not matching `video/*` |
| VIDEO_NOT_FOUND | 404 | Video not found | Any `:id` / `:publicId` endpoint when the video does not exist or the caller's channel does not own it |
| INVALID_VIDEO_STATE | 409 | Video is not in a state that allows this operation | complete / abort upload when `status` ≠ `draft` |
| UPLOAD_INCOMPLETE | 409 | Upload is incomplete or does not match the declared size | complete upload with zero uploaded parts or `HeadObject.ContentLength` ≠ declared `size` |
| VIDEO_NOT_READY | 409 | Video is not ready for playback | stream / download when `status` ≠ `ready` |

**Processing failure reasons** (persisted in `videos.failure_reason` by the worker, not HTTP errors; per `phase-03-videos/TD-12`):

| failure_reason | Retryable | Trigger |
|----------------|-----------|---------|
| SOURCE_UNREADABLE | No — thrown as BullMQ `UnrecoverableError` | ffprobe exits non-zero on the source, or the source has no video stream |
| THUMBNAIL_FAILED | No — `UnrecoverableError` | ffmpeg exits non-zero extracting the frame after metadata succeeded |
| PROCESSING_FAILED | Yes — after `attempts` (3) are exhausted | Any other error (storage, DB, timeout) on the final attempt |

### Events/Messages

#### video-processing → `process-video`

**Queue:** `video-processing` (BullMQ, Redis backend; key prefix `QUEUE_PREFIX`, test-scoped in tests per `phase-03-videos/TD-15`)
**Job name:** `process-video`

**Payload:**

```json
{ "videoId": "uuid" }
```

**Job options:** `jobId` = `videoId` (de-duplication); `attempts: 3`; `backoff: { type: 'exponential', delay: 5000 }` _(delay value is a plan default; `TD-12` fixes only exponential backoff)_; `removeOnComplete: { count: 1000 }`; `removeOnFail: { count: 5000 }` (per `phase-03-videos/TD-07`, `TD-08`, `TD-12`)

**Producer:** `VideoUploadsService.complete` in the API, after the `draft → processing` transition is committed (per `phase-03-videos/TD-06`, `TD-08`)
**Consumer:** `VideoProcessingConsumer` (`@Processor('video-processing')`, `WorkerHost`) in the `video-worker` container booted by `src/worker.ts` (per `phase-03-videos/TD-08`)
**Trigger:** client call to `POST /videos/:id/uploads/complete` succeeded
**Processing (consumer):**
1. Load the video by `videoId`; if `status` ≠ `processing`, finish without changes (idempotent re-delivery).
2. Presign an internal-endpoint `GetObject` URL for `source_key`; run `ffprobe -v error -print_format json -show_format -show_streams <url>` (per `phase-03-videos/TD-09`).
3. Run `ffmpeg -ss <10% of duration> -i <url> -frames:v 1 -vf scale='min(1280,iw)':-2 -f image2 -c:v mjpeg pipe:1` and `PutObject` the JPEG to `thumbnail_key` (per `phase-03-videos/TD-10`).
4. Conditional update `WHERE id = :videoId AND status = 'processing'` → `status = 'ready'`, metadata columns, `thumbnail_key`, `processed_at`.

**Outcome on failure:** unrecoverable errors (`SOURCE_UNREADABLE`, `THUMBNAIL_FAILED`) fail the job immediately; other errors retry with backoff. When the job is finally failed (`@OnWorkerEvent('failed')` with `attemptsMade ≥ attempts` or `UnrecoverableError`), the consumer sets `status = 'failed'`, `failure_reason`, `processed_at` (conditional on `status = 'processing'`). The source object is kept (per `phase-03-videos/TD-12`).
**Delivery semantics:** at-least-once (BullMQ); made idempotent by `jobId` de-duplication and the `status = 'processing'` guard on every write (per `phase-03-videos/TD-05`, `TD-08`).

---

## Dependency Map

```
SI-03.1 (root — deps + config)
└── SI-03.2 — depends on SI-03.1 (compose reusa as chaves de ambiente)
    ├── SI-03.3 — depends on SI-03.1, SI-03.2 (MinIO no ar)
    │   └── SI-03.8 — depends on SI-03.2, SI-03.3 (ffmpeg na imagem + URLs de leitura)
    └── SI-03.4 — depends on SI-03.1, SI-03.2 (Redis no ar)

SI-03.5 (root — entidade Video; depende só de Channel da Fase 02)

SI-03.3 + SI-03.5
└── SI-03.6 — POST /videos/uploads
    ├── SI-03.7 — depends on SI-03.4, SI-03.6 (complete enfileira o job)
    └── SI-03.10 — depends on SI-03.3, SI-03.6 (GET /videos/:publicId)
        └── SI-03.11 — depends on SI-03.3, SI-03.10 (stream/download)

SI-03.4 + SI-03.5 + SI-03.8
└── SI-03.9 — video worker

SI-03.7 + SI-03.9 + SI-03.10 + SI-03.11
└── SI-03.12 — e2e do pipeline completo
    └── SI-03.13 — documentação (CLAUDE.md, guia de testes, openapi.json)
```

Linearized implementation order: SI-03.1 → SI-03.2 → SI-03.3, SI-03.4, SI-03.5 (parallel) → SI-03.6, SI-03.8 (parallel) → SI-03.7, SI-03.9, SI-03.10 (parallel) → SI-03.11 → SI-03.12 → SI-03.13

---

## Deliverables

- [ ] SI-03.1 — Infra: dependências, namespaces de configuração e variáveis de ambiente
- [ ] SI-03.2 — Infra: MinIO, Redis e video-worker no Docker Compose
- [ ] SI-03.3 — StorageModule: clients S3 interno/público, multipart e URLs pré-assinadas
- [ ] SI-03.4 — QueueModule: BullMQ + Redis e producer do job de processamento
- [ ] SI-03.5 — Entidade Video, migration e geração de `public_id`
- [ ] SI-03.6 — Endpoint POST /videos/uploads (pré-cadastro do rascunho + abertura do multipart)
- [ ] SI-03.7 — Endpoints POST /videos/:id/uploads/complete e DELETE /videos/:id/uploads
- [ ] SI-03.8 — MediaModule: wrapper de ffprobe/ffmpeg (metadados e thumbnail)
- [ ] SI-03.9 — Video worker: entrypoint, WorkerModule e consumer `process-video`
- [ ] SI-03.10 — Endpoint GET /videos/:publicId (URL única + status e metadados)
- [ ] SI-03.11 — Endpoints GET /videos/:publicId/stream e GET /videos/:publicId/download
- [ ] SI-03.12 — Teste ponta a ponta do pipeline: upload → processamento → streaming
- [ ] SI-03.13 — Documentação: guia de testes, OpenAPI exportado e CLAUDE.md com a seção de vídeos

**Phase deliverables (per `docs/project-plan.md` → Fase 03):**

- [ ] Upload de até 10GB funcional, direto ao storage via multipart pré-assinado (a API não recebe os bytes)
- [ ] Processamento automático do vídeo (duração, metadados e thumbnail) pelo video-worker consumindo a fila
- [ ] Streaming funcionando (`206 Partial Content`) e download do vídeo
- [ ] URLs únicas geradas (`public_id` de 11 chars, índice único)
- [ ] Object storage (MinIO), fila (Redis/BullMQ) e worker subindo via `docker compose up -d`

**Full test suites:**

- [ ] Backend tests pass (`cd nestjs-project && docker compose exec nestjs-api npm test`)
- [ ] E2E tests pass (`cd nestjs-project && docker compose exec nestjs-api npm run test:e2e`)
- [ ] Type/compilation checks pass (`cd nestjs-project && docker compose exec nestjs-api npx tsc --noEmit`)
- [ ] Lint passes (`cd nestjs-project && docker compose exec nestjs-api npm run lint`)
- [ ] Project builds successfully (`cd nestjs-project && docker compose exec nestjs-api npm run build`)
