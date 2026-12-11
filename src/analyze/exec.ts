import { execFile } from "node:child_process";

/** Runs a local tool without a shell. Rejects with a message that says how to fix a missing binary. */
export function run(
  bin: string,
  args: string[],
  options: { timeoutMs: number; envHint: string; signal?: AbortSignal }
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      args,
      { timeout: options.timeoutMs, maxBuffer: 32 * 1024 * 1024, signal: options.signal },
      (error, stdout, stderr) => {
        if (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code === "ENOENT") {
            reject(new Error(`"${bin}" was not found. Install it or set ${options.envHint} to its full path.`));
            return;
          }
          if ((error as { killed?: boolean }).killed) {
            reject(new Error(`${bin} did not finish within ${Math.round(options.timeoutMs / 1000)} seconds.`));
            return;
          }
          reject(new Error(`${bin} failed: ${(stderr || error.message).trim().split("\n").slice(-5).join(" ")}`));
          return;
        }
        resolve({ stdout, stderr });
      }
    );
  });
}
