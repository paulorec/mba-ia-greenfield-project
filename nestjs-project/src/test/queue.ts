import type { Queue } from 'bullmq';

/** Key prefix used by integration/e2e suites — never the development prefix (phase-03-videos/TD-15). */
export const TEST_QUEUE_PREFIX = 'bull-test';

/** Must be called before the Nest testing module is created (config factories read process.env). */
export function useTestQueuePrefix(): void {
  process.env.QUEUE_PREFIX = TEST_QUEUE_PREFIX;
}

/** Removes the queue and all of its jobs. Only ever call it on the test-prefixed queue. */
export async function obliterateQueue(queue: Queue): Promise<void> {
  if (queue.opts.prefix !== TEST_QUEUE_PREFIX) {
    throw new Error(
      `Refusing to obliterate queue with prefix "${queue.opts.prefix}"`,
    );
  }
  await queue.obliterate({ force: true });
}
