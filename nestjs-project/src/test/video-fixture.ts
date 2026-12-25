import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runProcess } from '../media/run-process';

export interface VideoFixtureOptions {
  durationSeconds?: number;
  width?: number;
  height?: number;
}

/**
 * Generates a short H.264/AAC MP4 with ffmpeg's lavfi test sources in a temp
 * directory and returns its bytes (phase-03-videos/TD-15) — no binary fixtures in git.
 */
export async function createVideoFixture({
  durationSeconds = 3,
  width = 640,
  height = 360,
}: VideoFixtureOptions = {}): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), 'streamtube-fixture-'));
  const file = join(dir, 'fixture.mp4');
  try {
    await runProcess(
      'ffmpeg',
      [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        `testsrc=duration=${durationSeconds}:size=${width}x${height}:rate=25`,
        '-f',
        'lavfi',
        '-i',
        `sine=duration=${durationSeconds}`,
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-shortest',
        '-movflags',
        '+faststart',
        file,
      ],
      { timeoutMs: 60_000 },
    );
    return await readFile(file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
