/* oxlint-disable eslint/no-console, unicorn/no-useless-undefined, eslint/no-await-in-loop, eslint/prefer-template, eslint/curly, import/newline-after-import, typescript/no-confusing-void-expression -- a proof that is thrown away */
import { readFileSync } from "node:fs";

import type { Plugin } from "vite";

const KEEP = "src/renderer/src/keep-keyboard.ts";
const STATUS = "src/renderer/src/components/docs/DocStatus.tsx";
const INBOX = "src/renderer/src/components/docs/DocInbox.tsx";
const PLACE = "src/renderer/src/components/agent-answer.tsx";
const PLANTED: Record<string, string[][]> = {
  "0-before": [],
  "0-with-the-fix": [],
  "1-waits-by-mouse": [
    [
      KEEP,
      "const here = underKeyboard(click);\n  if (here === undefined) {\n    return;",
      "const here = underKeyboard(ESC);\n  if (here === undefined) {\n    return;",
    ],
  ],
  "2-waits-on-the-page": [
    [
      STATUS,
      "waitOn(place.current, click)",
      "waitOn(place.current.closest('main')!, click)",
    ],
  ],
  "3-window-closes-with-the-rest": [
    [
      INBOX,
      "flushSync(() => {\n      setChoosing(false)\n    })",
      "setChoosing(false)",
    ],
  ],
  "4-list-lets-go": [
    [INBOX, "const card = useLeaving()", "const card = undefined"],
  ],
  "5-line-lets-go": [[STATUS, "ref={goesByItself} ", ""]],
  "6-brings-back": [
    [
      STATUS,
      "if ((document.activeElement ?? document.body) === document.body) {",
      "if (askBtn.current) {",
    ],
  ],
  "7-gives-up-nowhere": [
    [STATUS, "askBtn.current?.disabled === true ? place : askBtn", "askBtn"],
  ],
  "8-lands-on-a-button": [
    [
      PLACE,
      "to.current?.focus({ preventScroll: true });",
      "(to.current?.querySelector<HTMLElement>('.btn--primary') ?? to.current)?.focus({ preventScroll: true });",
    ],
  ],
};
const BEFORE: Record<string, string> = {
  [INBOX]: "test/fixtures/before-DocInbox.tsx.txt",
  [STATUS]: "test/fixtures/before-DocStatus.tsx.txt",
};
export const planted = (name: string): Plugin => ({
  enforce: "pre",
  name: "planted",
  transform(code, id) {
    const path = id.replaceAll("\\", "/").split("?")[0]!;
    if (name === "0-before") {
      const file = Object.keys(BEFORE).find((one) => path.endsWith(one));
      if (file === undefined) return undefined;
      console.log("SONDA plantado", name);
      return readFileSync(BEFORE[file]!, "utf-8");
    }
    let out = code.replaceAll("\r\n", "\n");
    for (const [file, from, to] of PLANTED[name]!) {
      if (path.endsWith(file!)) {
        if (!out.includes(from!)) throw new Error(`${name}: nothing to break`);
        out = out.replaceAll(from!, () => to!);
        console.log("SONDA plantado", name);
      }
    }
    return out === code ? undefined : out;
  },
});
