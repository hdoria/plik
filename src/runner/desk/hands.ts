// The desktop's mouse and keyboard: one xdotool that reads what to do from its
// input, so that nothing typed is ever among a process's words, where any other
// could read it.
import { spawn } from "node:child_process";
import type { ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";

import { PASSING } from "./passing.ts";
import { SCREEN } from "./programs.ts";

// It answers this one, and so says that it did all that came before.
const SAY = "getmouselocation";

export class Hands {
  private readonly tool: ChildProcessByStdio<Writable, Readable, null>;
  private told: (() => void) | undefined;

  constructor(env: Record<string, string>) {
    this.tool = spawn("/usr/bin/xdotool", ["-"], {
      env,
      gid: SCREEN,
      stdio: ["pipe", "pipe", "ignore"],
      uid: SCREEN,
    });
    this.tool.on("error", () => {
      // Whoever asks next hears of it.
    });
    this.tool.stdin.on("error", () => {
      // As above.
    });
    this.tool.stdout.on("data", () => {
      this.told?.();
    });
  }

  end(): void {
    this.tool.kill("SIGKILL");
  }

  // Once it is done. One at a time.
  async do(words: string): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    try {
      // oxlint-disable-next-line promise/avoid-new -- a process has events, not promises
      await new Promise<void>((resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error("The hands didn't answer"));
        }, PASSING.handsMs);
        this.told = resolve;
        this.tool.stdin.write(`${words}\n${SAY}\n`);
      });
    } finally {
      clearTimeout(timer);
      this.told = undefined;
    }
  }
}
