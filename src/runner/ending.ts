// Ends whatever runs beside this program (docs/adr/0016), and says so only once
// none of it is left. What ran there may have been taken over, so nothing of it
// is asked, and all that is read of it is when each process started.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";

// To the kernel: every process this one can see, all at once, but for itself
// and the first. One after the other would miss those that start meanwhile.
const EVERYONE = -1;
// The kernel ends them right away, but for one in the middle of a write.
const GONE_MS = 5000;
const LOOK_MS = 5;
// The first of the space, which takes in the ones whose parent is gone.
const FIRST = "1";

// For tests: where the kernel lists the processes, and which is this program.
interface Seen {
  proc?: string;
  self?: number;
}

export interface EndingOptions extends Seen {
  goneMs?: number;
  // For tests too: how everyone is ended.
  kill?: (pid: number, signal: "SIGKILL") => void;
}

const codeOf = (error: unknown): unknown =>
  error instanceof Error && "code" in error ? error.code : undefined;

// Since the machine started, in hundredths of a second, as the kernel counts
// when a process started.
const now = (proc: string): number => {
  const [up = ""] = readFileSync(path.join(proc, "uptime"), "utf-8").split(" ");
  const at = Number(up.replace(".", ""));
  if (!/^\d+\.\d\d$/u.test(up) || !Number.isSafeInteger(at)) {
    throw new Error("Nobody says what time it is");
  }
  return at;
};

// Zero, before any other, when it can't be told. Infinity: it is gone.
const startOf = (proc: string, pid: string): number => {
  let stat: string;
  try {
    stat = readFileSync(path.join(proc, pid, "stat"), "utf-8");
  } catch (error) {
    const code = codeOf(error);
    return code === "ENOENT" || code === "ESRCH" ? Infinity : 0;
  }
  // The name comes in parentheses and may have anything in it. The start is the
  // twentieth of what follows.
  const start = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] ?? "";
  return /^\d+$/u.test(start) ? Number(start) : 0;
};

// When each process but this program and the first started.
const startsOf = ({ proc = "/proc", self = process.pid }: Seen): number[] =>
  readdirSync(proc)
    .filter(
      (pid) => /^\d+$/u.test(pid) && pid !== FIRST && pid !== String(self)
    )
    .map((pid) => startOf(proc, pid));

// For how long, in milliseconds, what runs beside this program has: the first of
// it to start, which is the container's own. Zero when there is none, or when it
// can't be told.
export function upFor(o: Seen = {}): number {
  const starts = startsOf(o).filter((start) => start !== Infinity);
  const first = Math.min(...starts);
  return starts.length === 0 || first === 0
    ? 0
    : Math.max(0, now(o.proc ?? "/proc") - first) * 10;
}

// False: some of it is still there. A process that started after everyone was
// ended is of the container that came next, whatever its number.
export async function ended(o: EndingOptions = {}): Promise<boolean> {
  const { goneMs = GONE_MS, proc = "/proc" } = o;
  const kill = o.kill ?? process.kill.bind(process);
  try {
    kill(EVERYONE, "SIGKILL");
  } catch (error) {
    // There was nobody.
    if (codeOf(error) !== "ESRCH") {
      throw error;
    }
  }
  // After it: one that started while everyone was being ended is of before.
  const then = now(proc);
  const until = Date.now() + goneMs;
  const isLeft = (): boolean => startsOf(o).some((start) => start <= then);
  while (isLeft()) {
    if (Date.now() >= until) {
      return false;
    }
    // oxlint-disable-next-line no-await-in-loop -- one look after the other
    await wait(LOOK_MS);
  }
  return true;
}
