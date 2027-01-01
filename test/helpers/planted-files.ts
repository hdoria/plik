// Never to merge: with PLANTED, the files of that broken rule are read in place of the app's own.
import { readFileSync } from "node:fs";

interface Planted {
  files: Record<string, string>;
  name: string;
}
const isPlanted = (read: unknown): read is Planted[] =>
  Array.isArray(read) &&
  read.every(
    (one: unknown) =>
      typeof one === "object" && one !== null && "files" in one && "name" in one
  );

export const plantedAt = (n: number): Planted => {
  const read: unknown = JSON.parse(
    readFileSync("test/fixtures/camera-planted.json", "utf-8")
  );
  const one = isPlanted(read) ? read[n] : undefined;
  if (one === undefined) {
    throw new Error(`No defect ${n}`);
  }
  return one;
};

export const plantedFiles = (): {
  enforce: "pre";
  load: (id: string) => string | null;
  name: string;
} => ({
  enforce: "pre",
  load: (id) => {
    const { PLANTED } = process.env;
    if (PLANTED === undefined) {
      return null;
    }
    const at = id.replaceAll("\\", "/").split("?", 1).join("");
    const { files } = plantedAt(Number(PLANTED));
    const name = Object.keys(files).find((one) => at.endsWith(`/${one}`));
    return name === undefined ? null : (files[name] ?? null);
  },
  name: "planted",
});
