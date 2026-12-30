// What an agent may start on the desktop: a program of the bar
// (docker/runner/desk/icewm/toolbar), or a file of the person's folder in the
// program for its kind. The agent names one, and says none of the words it is
// started with.
import { FILES } from "./programs.ts";

const OFFICE = [
  "/usr/lib/libreoffice/program/oosplash",
  "--norestore",
  "--nologo",
] as const;

export const STARTS = {
  documents: [...OFFICE, "--writer"],
  files: ["/usr/bin/pcmanfm"],
  images: ["/usr/bin/ristretto"],
  pdf: ["/usr/bin/qpdfview"],
  slides: [...OFFICE, "--impress"],
  spreadsheets: [...OFFICE, "--calc"],
  text: ["/usr/bin/mousepad", "--disable-server"],
} as const satisfies Record<string, readonly string[]>;
export type Start = keyof typeof STARTS;

export const isStart = (v: unknown): v is Start =>
  typeof v === "string" && Object.hasOwn(STARTS, v);

const ENDINGS: ReadonlyMap<string, Start> = new Map(
  (
    [
      ["documents", "doc docm docx odt ott rtf"],
      ["images", "bmp gif jpeg jpg png svg tif tiff webp"],
      ["pdf", "pdf"],
      ["slides", "odp ppt pptx"],
      ["spreadsheets", "csv ods xls xlsm xlsx"],
      ["text", "json log md txt xml"],
    ] as const
  ).flatMap(([start, endings]) =>
    endings.split(" ").map((one): [string, Start] => [one, start])
  )
);

const PATH = 1000;

// A name in that folder, and nothing that leads out of it or that it hides.
export const isFileName = (v: unknown): v is string =>
  typeof v === "string" &&
  v.length <= PATH &&
  !v.includes("\0") &&
  v.split("/").every((part) => part !== "" && !part.startsWith("."));

// Undefined: no program here is for it.
export const wordsFor = (file: string): readonly string[] | undefined => {
  const start = ENDINGS.get(
    /\.(?<end>[^./]+)$/u.exec(file)?.groups?.end?.toLowerCase() ?? ""
  );
  return start && [...STARTS[start], `${FILES}/${file}`];
};
