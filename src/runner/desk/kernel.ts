// What the kernel says of the desktop's processes.
import { readFileSync } from "node:fs";

const readText = (path: string): string => readFileSync(path, "utf-8");

// The state and then the numbers of one of the kernel's lines about a process.
// The name before them is in parentheses, and may have anything in it.
export const statOf = (at: string, read = readText): string[] => {
  const said = read(`/proc/${at}/stat`);
  return said.slice(said.lastIndexOf(")") + 2).split(" ");
};

// Counted in nanoseconds: the end of a line takes less than one of the hundredths
// of a second of the line above. Nothing: this kernel doesn't count it.
const nanosecondsOf = (pid: string, read: typeof readText): string => {
  try {
    return read(`/proc/${pid}/schedstat`).split(" ")[0] ?? "";
  } catch {
    return "";
  }
};

// How long the first threads of these have run, the ones that take the keys, when
// all of them are asleep. Nothing: one of them isn't. One that ended is asleep.
export const ranBy = (
  pids: readonly string[],
  read = readText
): string | undefined => {
  const all = pids
    .filter((pid) => /^\d+$/u.test(pid))
    .map((pid) => {
      try {
        return statOf(pid, read)[0] === "S"
          ? nanosecondsOf(pid, read)
          : undefined;
      } catch {
        return "";
      }
    });
  return all.includes(undefined) ? undefined : all.join(" ");
};
