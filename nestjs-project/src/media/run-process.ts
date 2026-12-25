import { spawn } from 'node:child_process';

const STDERR_MAX_CHARS = 4000;

export interface RunProcessOptions {
  /** Kills the process (SIGKILL) and rejects when exceeded. */
  timeoutMs: number;
}

/** A media binary exited with a non-zero code, was killed, or timed out. */
export class MediaProcessError extends Error {
  constructor(
    public readonly command: string,
    public readonly exitCode: number | null,
    public readonly stderr: string,
    public readonly timedOut = false,
  ) {
    super(
      timedOut
        ? `${command} timed out`
        : `${command} exited with code ${exitCode}: ${stderr.trim()}`,
    );
    this.name = 'MediaProcessError';
  }
}

/**
 * Runs a binary without a shell (arguments as an array, so URLs are never
 * interpreted) and resolves with its full stdout (phase-03-videos/TD-09).
 */
export function runProcess(
  command: string,
  args: string[],
  options: RunProcessOptions,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const stdout: Buffer[] = [];
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, options.timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < STDERR_MAX_CHARS) {
        stderr = (stderr + chunk.toString()).slice(0, STDERR_MAX_CHARS);
      }
    });

    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new MediaProcessError(command, code, stderr, true));
      } else if (code !== 0) {
        reject(new MediaProcessError(command, code, stderr));
      } else {
        resolve(Buffer.concat(stdout));
      }
    });
  });
}
