import { MediaProcessError, runProcess } from './run-process';

describe('runProcess', () => {
  const node = process.execPath;

  it('should resolve with the full stdout as a Buffer on exit code 0', async () => {
    const stdout = await runProcess(
      node,
      ['-e', 'process.stdout.write(Buffer.from([0xff, 0xd8, 0x00]))'],
      { timeoutMs: 10_000 },
    );

    expect(stdout).toEqual(Buffer.from([0xff, 0xd8, 0x00]));
  });

  it('should reject with MediaProcessError carrying exitCode and stderr on a non-zero exit', async () => {
    const run = runProcess(
      node,
      ['-e', 'process.stderr.write("boom"); process.exit(3)'],
      { timeoutMs: 10_000 },
    );

    await expect(run).rejects.toBeInstanceOf(MediaProcessError);
    await expect(run).rejects.toMatchObject({
      exitCode: 3,
      stderr: 'boom',
      timedOut: false,
    });
  });

  it('should truncate a very large stderr', async () => {
    const run = runProcess(
      node,
      ['-e', 'process.stderr.write("x".repeat(100000)); process.exit(1)'],
      { timeoutMs: 10_000 },
    );

    const error = (await run.catch((e: unknown) => e)) as MediaProcessError;
    expect(error.stderr.length).toBeLessThanOrEqual(4000);
  });

  it('should kill the process and reject as timed out when the timeout is exceeded', async () => {
    const started = Date.now();

    const run = runProcess(node, ['-e', 'setTimeout(() => {}, 30000)'], {
      timeoutMs: 300,
    });

    await expect(run).rejects.toMatchObject({ timedOut: true });
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('should pass arguments verbatim without a shell', async () => {
    const stdout = await runProcess(
      node,
      ['-e', 'process.stdout.write(process.argv[1])', '$(echo injected); ls'],
      { timeoutMs: 10_000 },
    );

    expect(stdout.toString()).toBe('$(echo injected); ls');
  });
});
