// Runs a program to its end, and says what it wrote. Rejects when it failed or
// took too long.
import { execFile } from "node:child_process";

const MOST = 1_000_000;

export interface As {
  env: Record<string, string>;
  gid?: number;
  timeout: number;
  uid?: number;
}

export async function did(
  program: string,
  words: readonly string[],
  as: As
): Promise<string> {
  // oxlint-disable-next-line promise/avoid-new -- a process has events, not promises
  return await new Promise((resolve, reject) => {
    const o = {
      ...as,
      cwd: "/",
      encoding: "utf-8",
      // One that takes no notice would go past its time.
      killSignal: "SIGKILL",
      maxBuffer: MOST,
    } as const;
    execFile(program, words, o, (error, said) => {
      if (error === null) {
        resolve(said);
      } else {
        reject(new Error(`${program} failed`));
      }
    });
  });
}
