// What a person downloads before the first screen: the scripts that the built
// page names, with all they import. What most openings never show has to stay
// out of them, and nothing else notices when an import brings it back.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const page = path.join("out", "renderer");
const html = readFileSync(path.join(page, "index.html"), "utf-8");
const opening = [
  ...html.matchAll(/(?:href|src)="\.\/(?<file>[^"]+\.js)"/gu),
].flatMap(({ groups }) => groups?.file ?? []);
if (!opening.some((file) => file.startsWith("assets/"))) {
  throw new Error("The page names none of the app's scripts");
}

// The history of versions, by the headings that every version has.
const headings =
  readFileSync("CHANGELOG.md", "utf-8").match(/^## \[\d[^\n\r]*/gmu) ?? [];
if (headings.length === 0) {
  throw new Error("CHANGELOG.md has no version");
}
for (const file of opening) {
  const script = readFileSync(path.join(page, file), "utf-8");
  if (headings.some((heading) => script.includes(heading))) {
    throw new Error(
      `CHANGELOG.md comes with the page again, in ${file}: read it with src/renderer/src/changelog.ts`
    );
  }
}
// Apart, the news after an update still find it.
if (
  !readdirSync(path.join(page, "assets")).some((file) =>
    /^CHANGELOG-.+\.md$/u.test(file)
  )
) {
  throw new Error("CHANGELOG.md isn't among the page's files");
}
