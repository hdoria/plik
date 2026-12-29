// The screen, what is always on it and the programs opened there: the steps of
// a desktop's handover (passing.ts), done for real.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";

import { endAll } from "../holder.ts";
import { firstLine } from "../protocol.ts";
import { END_LINE, LET_GO, rareWord } from "./acts.ts";
import type { Step } from "./acts.ts";
import { Agent } from "./agent.ts";
import type { AgentAsk, Answer, Body } from "./agent.ts";
import { BUS_ADDRESS } from "./bus.ts";
import { did } from "./did.ts";
import { Eyes } from "./eyes.ts";
import { folderOf } from "./files-said.ts";
import type { FolderSaid } from "./files-said.ts";
import { Hands } from "./hands.ts";
import { ranBy, statOf } from "./kernel.ts";
import { LineEnds } from "./line-ends.ts";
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
const HALT_MS = 10;
const CALM = { looks: 4, ms: 40 } as const;

const SCREEN_ENV = { DISPLAY: ":0", LANG: "C.UTF-8", PATH: "/usr/bin" };
// Where the programs say what their windows have, for whoever can't see them.
const BUS_ENV = { AT_SPI_BUS_ADDRESS: BUS_ADDRESS };
// Everything the programs get from here.
const ENV = {
  ...SCREEN_ENV,
  ...BUS_ENV,
  // Kept for as long as the program is open. Nothing of it stays anyway.
  GSETTINGS_BACKEND: "memory",
  HOME: FILES,
  // Its settings are these, and nobody's own are looked for.
  ICEWM_PRIVCFG: "/opt/desk/icewm",
  // The PDF reader says nothing of its windows until it is told that somebody
  // asks.
  QT_LINUX_ACCESSIBILITY_ALWAYS_ON: "1",
  // LibreOffice, with the buttons of the others.
  SAL_USE_VCLPLUGIN: "gtk3",
  TMPDIR: "/tmp",
  XDG_CACHE_HOME: `${STATE}/cache`,
  XDG_CONFIG_HOME: `${STATE}/config`,
  XDG_DATA_HOME: `${STATE}/data`,
  XDG_STATE_HOME: `${STATE}/state`,
};

// Ended, or standing still.
const RESTS = new Set(["T", "X", "Z", "t"]);
const restsNow = (pid: string): boolean => {
  try {
    return readdirSync(`/proc/${pid}/task`).every((one) =>
      RESTS.has(statOf(`${pid}/task/${one}`)[0] ?? "")
    );
  } catch {
    return true;
  }
};

const tellAll = (pids: readonly string[], signal: NodeJS.Signals): void => {
  for (const pid of pids) {
    try {
      process.kill(Number(pid), signal);
    } catch {
      // It ended meanwhile.
    }
  }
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

const all = (): string[] =>
  readdirSync("/proc").filter((pid) => /^\d+$/u.test(pid));
const programs = (): string[] => all().filter((pid) => uidOf(pid) === USER);

// Whether any of its threads runs or would, and how long it has, its own time
// and the kernel's for it, which are counted in hundredths of a second.
const workOf = (pid: string): { runs: boolean; worked: number } => {
  try {
    const said = statOf(pid);
    return {
      runs: readdirSync(`/proc/${pid}/task`).some((one) =>
        ["D", "R"].includes(statOf(`${pid}/task/${one}`)[0] ?? "")
      ),
      worked: (Number(said[11]) + Number(said[12])) * 10,
    };
  } catch {
    // It ended meanwhile, which is something it did.
    return { runs: true, worked: 0 };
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

// One that was starting another when it was looked at leaves that one out, so
// they are looked at once more after all of them stand still.
const halt = async (): Promise<void> => {
  const end = now() + PASSING.toolMs;
  for (let looks = 0; looks < 2;) {
    const moving = programs().filter((pid) => !restsNow(pid));
    if (now() >= end) {
      throw new Error("A program goes on");
    }
    tellAll(moving, "SIGSTOP");
    looks = moving.length === 0 ? looks + 1 : 0;
    // oxlint-disable-next-line no-await-in-loop -- one look after the other
    await wait(HALT_MS);
  }
};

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
const inFront = async (withinMs: number): Promise<string> => {
  try {
    const said = await did(
      "/usr/bin/xdotool",
      ["getwindowfocus", "getwindowpid"],
      {
        env: SCREEN_ENV,
        gid: SCREEN,
        timeout: Math.max(1, Math.ceil(withinMs)),
        uid: SCREEN,
      }
    );
    return said.trim();
  } catch {
    return "";
  }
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
const begin = (words: readonly string[]): ChildProcess =>
  spawn(process.execPath, [`${HERE}/begin.ts`, String(USER), ...words], {
    detached: true,
    env: ENV,
    stdio: "ignore",
  }).on("error", () => {
    // It isn't up, which is what is looked at.
  });

const askFolder = async (args: readonly string[]): Promise<unknown> => {
  const said = await did(process.execPath, [`${HERE}/folder.ts`, ...args], {
    env: {},
    timeout: PASSING.toolMs,
  });
  return JSON.parse(said);
};

const file = async (name: string): Promise<boolean> => {
  const found = await askFolder([name]);
  if (typeof found !== "boolean") {
    throw new TypeError("Not a file answer");
  }
  return found;
};

// What is in the person's folder, by a program that may enter it.
const files = async (): Promise<FolderSaid> => {
  const folder = folderOf(await askFolder([]));
  if (folder === undefined) {
    throw new Error("Not a folder");
  }
  return folder;
};

// Until each of them did what it had to, as after the end of a line, but for
// longer: one that opens a window stops more than once on its way.
const calm = async (
  pids: () => readonly string[],
  ms: number,
  goes: () => boolean
): Promise<void> => {
  const end = now() + ms;
  let before: string | undefined;
  for (let looks = 0; looks < CALM.looks && now() < end && goes();) {
    // oxlint-disable-next-line no-await-in-loop -- one look after the other
    await wait(CALM.ms);
    const ran = ranBy(pids());
    looks = ran !== undefined && ran === before ? looks + 1 : 0;
    before = ran;
  }
};

// There before any program, which looks for it only once, when it starts. It
// says where it is once it listens, and starts the list of who is there when
// the first one asks for it.
const startBus = async (end: number): Promise<void> => {
  const words = ["--config-file=/opt/desk/bus.conf", "--nofork"];
  const bus = spawn("/usr/bin/dbus-daemon", [...words, "--print-address"], {
    env: { ...SCREEN_ENV, ...BUS_ENV },
    gid: SCREEN,
    stdio: ["ignore", "pipe", "ignore"],
    uid: SCREEN,
  });
  bus.on("error", () => {
    // It says nothing then.
  });
  const late = global.setTimeout(() => {
    bus.kill("SIGKILL");
  }, end - now());
  await firstLine(bus.stdout);
  clearTimeout(late);
};

export class Session implements Steps {
  readonly pictures = new Pictures();
  readonly ask = ask;
  readonly forget = forget;
  readonly now = now;
  readonly tidy = tidy;
  readonly wait = wait;
  // Of the screen that is there now.
  private hands: Hands | undefined;
  private readonly eyes = new Eyes();
  private spare = new SpareKeys(lend);
  // What is always there: the screen, and the windows' frames with the bar.
  private always: ChildProcess[] = [];
  private act: Promise<void> = Promise.resolve();

  // The acts of whoever has the turn, one after the other.
  async do(steps: readonly Step[], goes: () => boolean): Promise<boolean> {
    return await this.next(async () => await this.each(steps, goes));
  }

  // What an agent does with it, among those acts.
  async agent(
    asked: AgentAsk,
    goes: () => boolean
  ): Promise<Answer | undefined> {
    const body: Body = {
      does: async (steps) => await this.each(steps, goes),
      file,
      files,
      rest: async (ms) => {
        await calm(this.opened, ms, goes);
      },
      see: async () => await this.eyes.look(),
      starts: (words) => {
        begin(words);
      },
      under: async (x, y) => await this.eyes.under(x, y),
      wait,
      windows: async () => await this.eyes.windows(),
    };
    return await this.next(async () => await new Agent(body, goes).do(asked));
  }

  // With every program of the desktop's user standing still, so that its files
  // are of one moment. The hands wait.
  async still(act: () => Promise<void>): Promise<void> {
    await this.next(async () => {
      try {
        await halt();
        await act();
      } finally {
        tellAll(programs(), "SIGCONT");
      }
    });
  }

  private async next<T>(act: () => Promise<T>): Promise<T> {
    const before = this.act;
    const own = (async (): Promise<T> => {
      await before;
      return await act();
    })();
    this.act = over(own);
    return await own;
  }

  private async each(
    steps: readonly Step[],
    goes: () => boolean
  ): Promise<boolean> {
    const ends = new LineEnds({
      inFront,
      now,
      // With the screen, which may owe the program an answer.
      ranBy: (pid) => ranBy([pid, String(this.always[0]?.pid)]),
      wait,
    });
    for (const step of steps) {
      if (!goes() || this.hands === undefined) {
        return false;
      }
      // oxlint-disable-next-line no-await-in-loop -- one part after the other
      await this.byHand(this.hands, step);
      if (typeof step !== "string" && "ends" in step) {
        // oxlint-disable-next-line no-await-in-loop -- as above
        await ends.rest();
      }
    }
    return true;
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

  private readonly isKept = (pid: string): boolean =>
    this.always.some((one) => String(one.pid) === pid);

  // Without the windows' frames, which wake many times a second with nothing to
  // do and so are never found at rest.
  private readonly opened = (): string[] =>
    programs().filter((pid) => !this.isKept(pid));

  readonly left = (): ReturnType<Steps["left"]> => {
    const uids = all().map((pid) => [pid, uidOf(pid)] as const);
    const opened = uids
      .filter(([pid, uid]) => uid === USER && !this.isKept(pid))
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
    this.eyes.end();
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
    await startBus(end);
    this.always.push(begin(["/usr/bin/icewm"]));
    const bar = ["search", "--onlyvisible", "--name", "TaskBar"];
    await until(bar, end);
    if (!this.stands()) {
      throw new Error("The desktop didn't stay up");
    }
    this.hands = new Hands(SCREEN_ENV);
  };
}
