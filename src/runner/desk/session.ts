// The screen, what is always on it and the programs opened there: the steps of
// a desktop's handover (passing.ts), done for real.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";

import { endAll } from "../holder.ts";
import { END_LINE, LET_GO, rareWord } from "./acts.ts";
import type { Step } from "./acts.ts";
import { did } from "./did.ts";
import { Hands } from "./hands.ts";
import { PASSING } from "./passing.ts";
import type { Steps } from "./passing.ts";
import { Pictures, SIZE } from "./picture.ts";
import { FILES, KEYBOARD, SCREEN, STATE, USER } from "./programs.ts";
import { SpareKeys } from "./spare.ts";

const HERE = import.meta.dirname;

// -ac: whoever can call it is in this container and is let in. It is what the
// desktop's user is there for.
const XVFB =
  `:0 -screen 0 ${SIZE.width}x${SIZE.height}x24 -fbdir /screen -nolisten tcp -ac -noreset`.split(
    " "
  );
// What is seen behind the windows.
const BEHIND = "#3d4a5c";
const LOOK_MS = 150;
const REST_LOOK_MS = 10;

const SCREEN_ENV = { DISPLAY: ":0", LANG: "C.UTF-8", PATH: "/usr/bin" };
// Everything the programs get from here.
const ENV = {
  ...SCREEN_ENV,
  // Kept for as long as the program is open. Nothing of it stays anyway.
  GSETTINGS_BACKEND: "memory",
  HOME: FILES,
  // Its settings are these, and nobody's own are looked for.
  ICEWM_PRIVCFG: "/opt/desk/icewm",
  // LibreOffice, with the buttons of the others.
  SAL_USE_VCLPLUGIN: "gtk3",
  TMPDIR: "/tmp",
  XDG_CACHE_HOME: `${STATE}/cache`,
  XDG_CONFIG_HOME: `${STATE}/config`,
  XDG_DATA_HOME: `${STATE}/data`,
  XDG_STATE_HOME: `${STATE}/state`,
};

const uidOf = (pid: string): number | undefined => {
  try {
    const said = readFileSync(`/proc/${pid}/status`, "utf-8");
    // One that ended and waits to be counted holds nothing.
    return /^State:\s+[ZX]/mu.test(said)
      ? undefined
      : Number(/^Uid:\s+(?<uid>\d+)/mu.exec(said)?.groups?.uid);
  } catch {
    // It ended meanwhile.
    return undefined;
  }
};

// The state and then the numbers of one of the kernel's lines about a process.
// The name before them is in parentheses, and may have anything in it.
const statOf = (at: string): string[] => {
  const said = readFileSync(`/proc/${at}/stat`, "utf-8");
  return said.slice(said.lastIndexOf(")") + 2).split(" ");
};

// Whether any of its threads runs or would, and how long it has, its own time
// and the kernel's for it, which are counted in hundredths of a second.
const workOf = (pid: string): { runs: boolean; worked: number } => {
  try {
    const all = statOf(pid);
    return {
      runs: readdirSync(`/proc/${pid}/task`).some((one) =>
        ["D", "R"].includes(statOf(`${pid}/task/${one}`)[0] ?? "")
      ),
      worked: (Number(all[11]) + Number(all[12])) * 10,
    };
  } catch {
    // It ended meanwhile, which is something it did.
    return { runs: true, worked: 0 };
  }
};

const isAwake = (pid: string): boolean => {
  try {
    return /^\d+$/u.test(pid) && statOf(pid)[0] !== "S";
  } catch {
    // It ended meanwhile.
    return false;
  }
};

const isUp = (child: ChildProcess | undefined): boolean =>
  child?.pid !== undefined &&
  child.exitCode === null &&
  child.signalCode === null;

const wait = async (ms: number): Promise<void> => {
  await setTimeout(ms);
};

// However it went: the next one may go.
const over = async (act: Promise<unknown>): Promise<void> => {
  try {
    await act;
  } catch {
    // Whoever asked for it hears so.
  }
};

const now = (): number => performance.now();

const inScreen = async (
  name: string,
  words: readonly string[],
  end = Number.POSITIVE_INFINITY,
  input?: string
): Promise<void> => {
  await did(`/usr/bin/${name}`, words, {
    env: SCREEN_ENV,
    gid: SCREEN,
    input,
    // None at all is what 0 would be.
    timeout: Math.max(1, Math.min(PASSING.toolMs, Math.ceil(end - now()))),
    uid: SCREEN,
  });
};

// Until the screen has an answer to it.
const until = async (words: readonly string[], end: number): Promise<void> => {
  for (;;) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one try after the other
      await inScreen("xdotool", words, end);
      return;
    } catch (error) {
      if (now() >= end) {
        throw error;
      }
      // oxlint-disable-next-line no-await-in-loop -- as above
      await wait(LOOK_MS);
    }
  }
};

// Twice, or the screen would have it be the small letter, and this one with shift.
const lend = async (key: number, code: string): Promise<void> => {
  await inScreen(
    "xmodmap",
    ["-"],
    undefined,
    `keycode ${key} = ${code} ${code}\n`
  );
};

// The program whose window is typed in, or nothing when it doesn't say.
const inFront = async (): Promise<string> => {
  try {
    const said = await did(
      "/usr/bin/xdotool",
      ["getwindowfocus", "getwindowpid"],
      { env: SCREEN_ENV, gid: SCREEN, timeout: PASSING.toolMs, uid: SCREEN }
    );
    return said.trim();
  } catch {
    return "";
  }
};

// Until a program did all it had to: its first thread, which is the one that
// takes the keys, sleeps.
const rests = async (pid: string, end: number): Promise<void> => {
  do {
    // oxlint-disable-next-line no-await-in-loop -- one look after the other
    await wait(REST_LOOK_MS);
  } while (now() < end && isAwake(pid));
};

const forget = async (): Promise<void> => {
  // The two there are: what was copied and what was selected.
  await Promise.all([
    inScreen("xsel", ["--clear", "--clipboard"]),
    inScreen("xsel", ["--clear", "--primary"]),
  ]);
};

const ask = async (): Promise<void> => {
  try {
    await inScreen("icesh", ["-a", "close"]);
  } catch {
    // Nothing to ask, or a screen that is gone. They are forced later.
  }
};

const tidy = async (): Promise<void> => {
  // The user's first: they may have left something in a folder of the screen's.
  for (const uid of [USER, SCREEN]) {
    // oxlint-disable-next-line no-await-in-loop -- one user after the other
    await did(process.execPath, [`${HERE}/tidy.ts`, String(uid)], {
      env: {},
      timeout: PASSING.tidyMs,
    });
  }
};

// Started as the desktop's user.
const begin = (name: string): ChildProcess =>
  spawn(
    process.execPath,
    [`${HERE}/begin.ts`, String(USER), `/usr/bin/${name}`],
    { detached: true, env: ENV, stdio: "ignore" }
  ).on("error", () => {
    // It isn't up, which is what is looked at.
  });

export class Session implements Steps {
  readonly pictures = new Pictures();
  readonly ask = ask;
  readonly forget = forget;
  readonly now = now;
  readonly tidy = tidy;
  readonly wait = wait;
  // Of the screen that is there now.
  private hands: Hands | undefined;
  private spare = new SpareKeys(lend);
  // What is always there: the screen, and the windows' frames with the bar.
  private always: ChildProcess[] = [];
  private act: Promise<void> = Promise.resolve();

  // The acts of whoever has the turn, one after the other.
  async do(steps: readonly Step[], goes: () => boolean): Promise<boolean> {
    const before = this.act;
    const own = (async (): Promise<boolean> => {
      await before;
      let front: string | undefined;
      let left: number = PASSING.linesMs;
      for (const step of steps) {
        if (!goes() || this.hands === undefined) {
          return false;
        }
        // oxlint-disable-next-line no-await-in-loop -- one part after the other
        await this.byHand(this.hands, step);
        if (typeof step !== "string" && "ends" in step) {
          // oxlint-disable-next-line no-await-in-loop -- once, at the first one
          front ??= await inFront();
          const from = now();
          // oxlint-disable-next-line no-await-in-loop -- as above
          await rests(front, from + Math.min(PASSING.lineMs, left));
          left -= now() - from;
        }
      }
      return true;
    })();
    this.act = over(own);
    return await own;
  }

  // One that didn't answer may still do so, and that would pass for the answer
  // to what is asked next.
  private async byHand(hands: Hands, step: Step): Promise<void> {
    try {
      if (typeof step === "string") {
        await hands.do(step);
      } else if ("ends" in step) {
        await hands.do(END_LINE);
      } else {
        await hands.do(rareWord(await this.spare.of(step.rare)));
      }
    } catch (error) {
      hands.end();
      this.hands = new Hands(SCREEN_ENV);
      throw error;
    }
  }

  readonly blank = (): void => {
    this.pictures.forget();
  };

  readonly stands = (): boolean =>
    this.always.length > 0 && this.always.every(isUp);

  readonly left = (): ReturnType<Steps["left"]> => {
    const always = new Set(this.always.map(({ pid }) => String(pid)));
    const uids = readdirSync("/proc")
      .filter((pid) => /^\d+$/u.test(pid))
      .map((pid) => [pid, uidOf(pid)] as const);
    const opened = uids
      .filter(([pid, uid]) => uid === USER && !always.has(pid))
      .map(([pid]) => workOf(pid));
    return {
      all: uids.filter(([, uid]) => uid === USER || uid === SCREEN).length,
      opened: opened.length,
      runs: opened.some(({ runs }) => runs),
      worked: opened.reduce((sum, { worked }) => sum + worked, 0),
    };
  };

  readonly release = async (goes = this.stands): Promise<void> => {
    try {
      await this.do([LET_GO], goes);
    } catch {
      // A screen that stands and does nothing is as good as gone: whoever has
      // it next hears so at their first act.
    }
  };

  readonly force = (): void => {
    this.always = [];
    this.hands = undefined;
    endAll();
  };

  readonly start = async (): Promise<void> => {
    const end = now() + PASSING.startMs;
    const screen = spawn("/usr/bin/Xvfb", XVFB, {
      env: SCREEN_ENV,
      gid: SCREEN,
      stdio: "ignore",
      uid: SCREEN,
    });
    this.always = [screen];
    this.spare = new SpareKeys(lend);
    await until(["getdisplaygeometry"], end);
    // Before anything reads it: the hands do so only once, when they start. What
    // it says of keys no program here knows is no reason to stop.
    await inScreen("xkbcomp", ["-w0", KEYBOARD, ":0"], end);
    // A key pressed once is one letter, however long it takes to let it go.
    await inScreen("xset", ["r", "off"], end);
    await inScreen("xsetroot", ["-solid", BEHIND], end);
    this.always.push(begin("icewm"));
    const bar = ["search", "--onlyvisible", "--name", "TaskBar"];
    await until(bar, end);
    if (!this.stands()) {
      throw new Error("The desktop didn't stay up");
    }
    this.hands = new Hands(SCREEN_ENV);
  };
}
