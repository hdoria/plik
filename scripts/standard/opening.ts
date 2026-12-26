// What must not come with the page. The history of versions was once inside its
// first script, and everyone downloaded it on every opening: nothing else
// notices when an import brings it back, into any of the page's scripts.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const page = path.join("out", "renderer");
const files = readdirSync(page, { encoding: "utf-8", recursive: true });
const scripts = files.filter((file) => file.endsWith(".js"));
if (!scripts.some((file) => path.dirname(file) === "assets")) {
  throw new Error("The build has none of the page's scripts");
}

// By the headings that every version has.
const headings =
  readFileSync("CHANGELOG.md", "utf-8").match(/^## \[\d[^\n\r]*/gmu) ?? [];
if (headings.length === 0) {
  throw new Error("CHANGELOG.md has no version");
}
for (const file of scripts) {
  const script = readFileSync(path.join(page, file), "utf-8");
  if (headings.some((heading) => script.includes(heading))) {
    throw new Error(
      `CHANGELOG.md is inside ${file}: read it with src/renderer/src/changelog.ts`
    );
  }
}
// Apart, whoever shows the news still finds it.
if (!files.some((file) => /CHANGELOG-[^/\\]+\.md$/u.test(file))) {
  throw new Error("CHANGELOG.md isn't among the page's files");
}
