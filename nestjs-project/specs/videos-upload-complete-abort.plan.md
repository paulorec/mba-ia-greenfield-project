---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.7
target_file: test/videos-upload-complete-abort.e2e-spec.ts
---

# POST /videos/:id/uploads/complete e DELETE /videos/:id/uploads — Test Plan

## Application Overview

`POST /videos/:id/uploads/complete` conclui o multipart no MinIO (ETags obtidos via `ListParts`), confere o tamanho do objeto contra o declarado, muda o vídeo de `draft` para `processing` com update condicional e enfileira o job `process-video` `{ videoId }` na fila `video-processing` (BullMQ/Redis). `DELETE /videos/:id/uploads` cancela o upload: aborta o multipart e apaga o rascunho. Ambos exigem que o vídeo pertença ao canal do usuário (senão `404 VIDEO_NOT_FOUND`) e esteja em `draft` (senão `409 INVALID_VIDEO_STATE`).

## Test Scenarios

### 1. Concluir upload e disparar processamento

**Setup:** `beforeEach` — `cleanAllTables(dataSource)`, `emptyBucket()`, `obliterateQueue()` (prefixo `bull-test`); app NestJS de teste com pipes/filtros de `main.ts`, **sem** worker (o job deve permanecer na fila); usuário A logado; vídeo iniciado via `POST /videos/uploads` e partes enviadas por `PUT` nas URLs pré-assinadas.

#### 1.1. complete-retorna-202-e-marca-processing

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-11-29T15:39:23Z

**Steps:**
  1. POST /videos/{videoId}/uploads/complete com Bearer do usuário A
    - expect: status `202` com `{ videoId, publicId, status: "processing" }`
    - expect: linha em `videos` com `status = 'processing'` e `upload_id` nulo
    - expect: objeto `videos/{videoId}/source` existe no bucket com `ContentLength` = `size` declarado

#### 1.2. complete-enfileira-job-process-video

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-11-29T15:39:23Z

**Steps:**
  1. POST /videos/{videoId}/uploads/complete
    - expect: status `202`
  2. Ler os jobs `waiting` da fila `video-processing`
    - expect: exatamente 1 job `process-video` com `data` = `{ "videoId": "<videoId>" }` e `id` = `videoId`

#### 1.3. complete-repetido-retorna-409-sem-segundo-job

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-11-29T15:39:23Z

**Steps:**
  1. POST /videos/{videoId}/uploads/complete (primeira vez)
    - expect: status `202`
  2. POST /videos/{videoId}/uploads/complete (segunda vez)
    - expect: status `409`, body `error: "INVALID_VIDEO_STATE"`
    - expect: a fila continua com 1 único job para o `videoId`

#### 1.4. complete-sem-partes-retorna-409-upload-incomplete

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-11-29T15:39:23Z

**Steps:**
  1. POST /videos/uploads e **não** enviar nenhuma parte
  2. POST /videos/{videoId}/uploads/complete
    - expect: status `409`, body `error: "UPLOAD_INCOMPLETE"`
    - expect: a linha do rascunho não existe mais em `videos`
    - expect: nenhum job na fila

### 2. Ownership e validação

**Setup:** mesmo do grupo 1, mais um usuário B logado.

#### 2.1. complete-e-abort-de-outro-usuario-retornam-404

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-11-29T15:39:23Z

**Steps:**
  1. POST /videos/{videoId do usuário A}/uploads/complete com Bearer do usuário B
    - expect: status `404`, body `error: "VIDEO_NOT_FOUND"`
  2. DELETE /videos/{videoId do usuário A}/uploads com Bearer do usuário B
    - expect: status `404`, body `error: "VIDEO_NOT_FOUND"`
    - expect: o rascunho do usuário A continua em `draft`

#### 2.2. id-que-nao-e-uuid-retorna-400

**Covers AC:** #7
**Source:** auto
**Last sync:** 2026-11-29T15:39:23Z

**Steps:**
  1. POST /videos/not-a-uuid/uploads/complete
    - expect: status `400`, body `error: "VALIDATION_ERROR"`

### 3. Cancelar upload

**Setup:** mesmo do grupo 1.

#### 3.1. abort-remove-draft-e-409-fora-de-draft

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-11-29T15:39:23Z

**Steps:**
  1. POST /videos/uploads (vídeo X, sem completar) e DELETE /videos/{X}/uploads
    - expect: status `204`
    - expect: a linha de X não existe mais em `videos`
    - expect: `ListParts` do `uploadId` de X falha com `NoSuchUpload`
  2. Para um vídeo Y já concluído (`processing`), DELETE /videos/{Y}/uploads
    - expect: status `409`, body `error: "INVALID_VIDEO_STATE"`
