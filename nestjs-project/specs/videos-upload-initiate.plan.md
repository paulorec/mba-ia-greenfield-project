---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.6
target_file: test/videos-upload-initiate.e2e-spec.ts
---

# POST /videos/uploads — Test Plan

## Application Overview

`POST /videos/uploads` inicia o upload de um vídeo de até 10 GiB sem que os bytes passem pela API: valida o tamanho e o tipo declarados, pré-cadastra o vídeo como `draft` no canal do usuário autenticado e abre um upload multipart no MinIO, devolvendo uma URL pré-assinada (host público `S3_PUBLIC_ENDPOINT`) por parte de `UPLOAD_PART_SIZE_BYTES`. O cliente envia cada parte direto ao storage. Erros seguem o envelope `{ statusCode, error, message }`.

## Test Scenarios

### 1. Iniciar upload com pré-cadastro do rascunho

**Setup:** `beforeEach` — `cleanAllTables(dataSource)`, `emptyBucket()` no bucket de teste; app NestJS de teste via `Test.createTestingModule({ imports: [AppModule] }).compile()` reproduzindo `ValidationPipe` + `DomainExceptionFilter` + `ValidationExceptionFilter` de `main.ts`; usuário registrado, confirmado e logado (Bearer token).

#### 1.1. initiate-retorna-201-com-partes-pre-assinadas

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-11-29T15:39:23Z

**Steps:**
  1. POST /videos/uploads com `{ "fileName": "aula.mp4", "contentType": "video/mp4", "size": 157286400 }` e Bearer token
    - expect: status `201`
    - expect: body com `videoId` (uuid), `publicId` de 11 chars base64url, `status: "draft"`, `uploadId` não vazio, `partSize: 67108864`, `expiresAt` ISO-8601
    - expect: `parts` com 3 itens, `partNumber` 1, 2, 3 em ordem, cada um com `url` string

#### 1.2. initiate-persiste-draft-no-canal-do-usuario

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-11-29T15:39:23Z

**Steps:**
  1. POST /videos/uploads com `{ "fileName": "aula.mp4", "contentType": "video/mp4", "size": 157286400 }`
    - expect: status `201`
  2. Consultar `videos` pelo `videoId` retornado
    - expect: linha com `status = 'draft'`, `title = 'aula'`, `original_filename = 'aula.mp4'`, `mime_type = 'video/mp4'`, `size_bytes = 157286400`, `upload_id` = `uploadId` da resposta
    - expect: `channel_id` igual ao canal do usuário autenticado
  3. POST /videos/uploads com `{ "fileName": "aula.mp4", "contentType": "video/mp4", "size": 1024, "title": "Minha aula" }`
    - expect: linha persistida com `title = 'Minha aula'`

### 2. Limites de tamanho e tipo

**Setup:** mesmo do grupo 1.

#### 2.1. initiate-rejeita-acima-de-10gib-e-aceita-no-limite

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-11-29T15:39:23Z

**Steps:**
  1. POST /videos/uploads com `size: 10737418241`
    - expect: status `413`, body `error: "FILE_TOO_LARGE"`
    - expect: nenhuma linha criada em `videos`
  2. POST /videos/uploads com `size: 10737418240`
    - expect: status `201` com `parts` de 160 itens

#### 2.2. initiate-rejeita-content-type-nao-video

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-11-29T15:39:23Z

**Steps:**
  1. POST /videos/uploads com `{ "fileName": "foto.png", "contentType": "image/png", "size": 1024 }`
    - expect: status `415`, body `error: "UNSUPPORTED_MEDIA_TYPE"`
    - expect: nenhuma linha criada em `videos`

### 3. Validação e autenticação

**Setup:** mesmo do grupo 1.

#### 3.1. initiate-400-sem-filename-e-401-sem-token

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-11-29T15:39:23Z

**Steps:**
  1. POST /videos/uploads com `{ "contentType": "video/mp4", "size": 1024 }`
    - expect: status `400`, body `error: "VALIDATION_ERROR"`
  2. POST /videos/uploads com body válido e sem header `Authorization`
    - expect: status `401`

### 4. Upload direto ao storage

**Setup:** mesmo do grupo 1, com MinIO real do Compose.

#### 4.1. urls-das-partes-usam-host-publico-e-aceitam-put

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-11-29T15:39:23Z

**Steps:**
  1. POST /videos/uploads com `size: 1048576`
    - expect: `parts[0].url` tem o host de `S3_PUBLIC_ENDPOINT`
  2. PUT de 1048576 bytes em `parts[0].url` sem header `Authorization` (reescrevendo apenas o destino de rede para o MinIO alcançável pelo container, mantendo o header `Host` assinado)
    - expect: status `200` e header `ETag` presente
