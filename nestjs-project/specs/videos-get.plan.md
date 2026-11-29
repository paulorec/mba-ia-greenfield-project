---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.10
target_file: test/videos-get.e2e-spec.ts
---

# GET /videos/:publicId — Test Plan

## Application Overview

`GET /videos/:publicId` expõe o vídeo pela sua URL única (`public_id` de 11 chars) para o dono, com o status do ciclo `draft → processing → ready | failed`, os metadados extraídos pelo worker (duração, dimensões, codecs) e uma URL pré-assinada do thumbnail quando existe. Quem não é dono, ou um `publicId` inexistente, recebe `404 VIDEO_NOT_FOUND`.

## Test Scenarios

### 1. Consultar vídeo do dono

**Setup:** `beforeEach` — `cleanAllTables(dataSource)`, `emptyBucket()`; app NestJS de teste com pipes/filtros de `main.ts`; usuário A logado; vídeos semeados direto no banco via repositório nos estados `draft`, `processing`, `ready` (com metadados e `thumbnail_key`, JPEG gravado no bucket) e `failed` (`failure_reason = 'SOURCE_UNREADABLE'`).

#### 1.1. get-retorna-200-com-campos-do-contrato

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-11-29T15:39:23Z

**Steps:**
  1. GET /videos/{publicId do vídeo draft} com Bearer do usuário A
    - expect: status `200`
    - expect: body com `videoId`, `publicId`, `title`, `originalFilename`, `status: "draft"`, `mimeType`, `sizeBytes`, `createdAt` e as chaves de metadados presentes

#### 1.2. get-ready-traz-metadados-e-thumbnail-url

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-11-29T15:39:23Z

**Steps:**
  1. GET /videos/{publicId do vídeo ready}
    - expect: status `200`, `status: "ready"`, `durationSeconds`, `width`, `height` e `processedAt` não nulos
    - expect: `thumbnailUrl` é uma URL no host de `S3_PUBLIC_ENDPOINT`
  2. GET em `thumbnailUrl` (destino de rede ajustado para o MinIO do Compose, header `Host` assinado mantido)
    - expect: status `200` com `Content-Type: image/jpeg`

#### 1.3. get-draft-e-processing-sem-metadados

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-11-29T15:39:23Z

**Steps:**
  1. GET /videos/{publicId do vídeo processing}
    - expect: status `200`, `status: "processing"`, `durationSeconds: null`, `thumbnailUrl: null`

#### 1.4. get-failed-traz-failure-reason

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-11-29T15:39:23Z

**Steps:**
  1. GET /videos/{publicId do vídeo failed}
    - expect: status `200`, `status: "failed"`, `failureReason: "SOURCE_UNREADABLE"`

### 2. Ownership e autenticação

**Setup:** mesmo do grupo 1, mais um usuário B logado.

#### 2.1. get-de-outro-usuario-inexistente-e-sem-token

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-11-29T15:39:23Z

**Steps:**
  1. GET /videos/{publicId do usuário A} com Bearer do usuário B
    - expect: status `404`, body `error: "VIDEO_NOT_FOUND"`
  2. GET /videos/AAAAAAAAAAA (inexistente) com Bearer do usuário A
    - expect: status `404`, body `error: "VIDEO_NOT_FOUND"`
  3. GET /videos/{publicId} sem header `Authorization`
    - expect: status `401`
