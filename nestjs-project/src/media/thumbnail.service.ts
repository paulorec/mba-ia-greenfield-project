import { Injectable } from '@nestjs/common';
import { runProcess } from './run-process';

const THUMBNAIL_TIMEOUT_MS = 120_000;
const SEEK_RATIO = 0.1;
const SEEK_END_MARGIN_SECONDS = 0.1;
const SHORT_CLIP_SECONDS = 1;

/** 10% into the video, never past the last frame; 0 for very short clips (TD-10). */
export function thumbnailSeekSeconds(durationSeconds: number | null): number {
  if (!durationSeconds || durationSeconds < SHORT_CLIP_SECONDS) return 0;
  return Math.max(
    0,
    Math.min(
      durationSeconds * SEEK_RATIO,
      durationSeconds - SEEK_END_MARGIN_SECONDS,
    ),
  );
}

/** Extracts one JPEG frame over HTTP with ffmpeg (phase-03-videos/TD-10). */
@Injectable()
export class ThumbnailService {
  async extractFrame(
    url: string,
    durationSeconds: number | null,
  ): Promise<Buffer> {
    // -ss before -i: input seeking, so ffmpeg range-requests near the target
    // instead of decoding (or downloading) everything before it.
    return runProcess(
      'ffmpeg',
      [
        '-v',
        'error',
        '-ss',
        thumbnailSeekSeconds(durationSeconds).toFixed(3),
        '-i',
        url,
        '-frames:v',
        '1',
        '-vf',
        "scale='min(1280,iw)':-2",
        '-f',
        'image2',
        '-c:v',
        'mjpeg',
        'pipe:1',
      ],
      { timeoutMs: THUMBNAIL_TIMEOUT_MS },
    );
  }
}
