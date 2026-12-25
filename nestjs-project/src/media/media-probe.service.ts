import { Injectable } from '@nestjs/common';
import { MediaSourceUnreadableError } from './media.errors';
import { MediaProcessError, runProcess } from './run-process';

const PROBE_TIMEOUT_MS = 60_000;

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  [key: string]: unknown;
}

interface FfprobeOutput {
  format?: { duration?: string; size?: string; [key: string]: unknown };
  streams?: FfprobeStream[];
}

export interface MediaProbeResult {
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  sizeBytes: number | null;
  metadata: { format: Record<string, unknown>; streams: FfprobeStream[] };
}

function toNumber(value: string | undefined): number | null {
  if (value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Reads duration and stream metadata over HTTP with ffprobe (phase-03-videos/TD-09). */
@Injectable()
export class MediaProbeService {
  async probe(url: string): Promise<MediaProbeResult> {
    let output: FfprobeOutput;
    try {
      const stdout = await runProcess(
        'ffprobe',
        [
          '-v',
          'error',
          '-print_format',
          'json',
          '-show_format',
          '-show_streams',
          url,
        ],
        { timeoutMs: PROBE_TIMEOUT_MS },
      );
      output = JSON.parse(stdout.toString()) as FfprobeOutput;
    } catch (error) {
      if (error instanceof MediaProcessError && !error.timedOut) {
        throw new MediaSourceUnreadableError(
          error.stderr.trim() || 'ffprobe failed',
        );
      }
      throw error;
    }

    const streams = output.streams ?? [];
    const video = streams.find((s) => s.codec_type === 'video');
    if (!video) {
      throw new MediaSourceUnreadableError('no video stream');
    }
    const audio = streams.find((s) => s.codec_type === 'audio');
    const format = output.format ?? {};

    return {
      durationSeconds: toNumber(format.duration),
      width: video.width ?? null,
      height: video.height ?? null,
      videoCodec: video.codec_name ?? null,
      audioCodec: audio?.codec_name ?? null,
      sizeBytes: toNumber(format.size),
      metadata: { format, streams },
    };
  }
}
