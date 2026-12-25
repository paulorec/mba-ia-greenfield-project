---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.11
target_file: test/videos-playback.e2e-spec.ts
---

# GET /videos/:publicId/stream e GET /videos/:publicId/download — Test Plan

## Application Overview

Os endpoints de playback respondem `302` para uma URL `GetObject` pré-assinada de vida curta (`PLAYBACK_URL_TTL_SECONDS`, host `S3_PUBLIC_ENDPOINT`, `Cache-Control: no-store`). Para `stream`, o MinIO atende requisições `Range` com `206 Partial Content`, permitindo reprodução sem download completo; para `download`, a URL força `Content-Disposition: attachment; filename="<original_filename>"`. Só o dono acessa, e só com o vídeo `ready`.

## Test Scenarios

### 1. Streaming

**Setup:** `beforeEach` — `cleanAllTables(dataSource)`, `emptyBucket()`; app NestJS de teste com pipes/filtros de `main.ts`; usuário A logado; vídeo `ready` semeado com um arquivo de ≥ 4 KiB gravado em `videos/{id}/source` e `original_filename = 'aula.mp4'`. Requisições às URLs pré-assinadas usam o destino de rede do MinIO do Compose mantendo o header `Host` assinado.

#### 1.1. stream-retorna-302-para-url-publica

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-11-29T15:39:23Z

**Steps:**
  1. GET /videos/{publicId}/stream com Bearer do usuário A (sem seguir redirects)
    - expect: status `302`
    - expect: header `Location` no host de `S3_PUBLIC_ENDPOINT`
    - expect: header `Cache-Control: no-store`

#### 1.2. url-de-stream-atende-range-com-206

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-11-29T15:39:23Z

**Steps:**
  1. GET /videos/{publicId}/stream e capturar `Location`
  2. GET em `Location` com header `Range: bytes=0-1023`
    - expect: status `206`
    - expect: header `Content-Range: bytes 0-1023/<size_bytes>`
    - expect: corpo com exatamente 1024 bytes iguais aos primeiros 1024 bytes do arquivo

### 2. Download

**Setup:** mesmo do grupo 1.

#### 2.1. download-forca-attachment-com-nome-original

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-11-29T15:39:23Z

**Steps:**
  1. GET /videos/{publicId}/download (sem seguir redirects)
    - expect: status `302` com `Location`
  2. GET em `Location` sem `Range`
    - expect: status `200`
    - expect: header `Content-Disposition: attachment; filename="aula.mp4"`
    - expect: corpo com todos os bytes do arquivo

### 3. Estado e ownership

**Setup:** mesmo do grupo 1, mais vídeos do usuário A em `processing` e `failed`, e um usuário B logado.

#### 3.1. stream-e-download-de-video-nao-pronto-retornam-409

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-11-29T15:39:23Z

**Steps:**
  1. GET /videos/{publicId do vídeo processing}/stream
    - expect: status `409`, body `error: "VIDEO_NOT_READY"`
  2. GET /videos/{publicId do vídeo failed}/download
    - expect: status `409`, body `error: "VIDEO_NOT_READY"`

#### 3.2. stream-e-download-de-outro-usuario-ou-sem-token

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-11-29T15:39:23Z

**Steps:**
  1. GET /videos/{publicId do usuário A}/stream com Bearer do usuário B
    - expect: status `404`, body `error: "VIDEO_NOT_FOUND"`
  2. GET /videos/{publicId do usuário A}/download com Bearer do usuário B
    - expect: status `404`, body `error: "VIDEO_NOT_FOUND"`
  3. GET /videos/{publicId}/stream sem header `Authorization`
    - expect: status `401`
