// For a program that starts as root only to be able to be another user, whose
// folders the box's own program can't enter. Nothing of it is left root.
export const become = (uid: number): void => {
  process.setgroups?.([]);
  process.setgid?.(uid);
  process.setuid?.(uid);
  if (process.getuid?.() !== uid) {
    throw new Error("Still another user");
  }
};
