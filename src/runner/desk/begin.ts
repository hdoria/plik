// Becomes a program of the desktop's: node begin.ts <uid> <program> <words…>.
// It starts as root, so that what it becomes is the first to go when the memory
// ends and comes last for the CPU, and nothing of it is left root.
import { writeFileSync } from "node:fs";
import { setPriority } from "node:os";

const [uid = "", program = "", ...words] = process.argv.slice(2);
writeFileSync("/proc/self/oom_score_adj", "1000");
setPriority(10);
process.setgroups?.([]);
process.setgid?.(Number(uid));
process.setuid?.(Number(uid));
if (process.getuid?.() !== Number(uid)) {
  throw new Error("Still another user");
}
process.chdir(process.env.HOME ?? "/");
process.execve?.(program, [program, ...words], process.env);
