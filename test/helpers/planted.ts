/* oxlint-disable eslint/no-console, unicorn/no-useless-undefined, eslint/no-await-in-loop, eslint/prefer-template, eslint/curly, import/newline-after-import, vitest/expect-expect, vitest/padding-around-test-blocks, typescript/no-confusing-void-expression -- a proof that is thrown away */
import { readFileSync } from "node:fs";

import type { Plugin } from "vite";

const PLANTED: Record<string, string[][]> = {
  "0-with-the-fix": [],
  "0-before": [],
  "1-waits-by-mouse": [
    [
      "src/renderer/src/keep-keyboard.ts",
      "const here = underKeyboard(click);\n  if (here === undefined) {\n    return;",
      "const here = underKeyboard(ESC);\n  if (here === undefined) {\n    return;",
    ],
  ],
  "2-waits-on-the-page": [
    [
      "src/renderer/src/components/PostgresToolApprovals.tsx",
      "waitOn(title, click)",
      "waitOn(title.closest('main')!, click)",
    ],
  ],
  "3-takes-it-back-when-not-taken": [
    [
      "src/renderer/src/components/PostgresToolApprovals.tsx",
      "      } else {\n        mine.current = undefined\n",
      "      } else {\n        mine.current = undefined\n        focusOn(card.current, TITLE)\n",
    ],
  ],
  "4-takes-it-back-at-the-end": [
    [
      "src/renderer/src/components/PostgresToolApprovals.tsx",
      "(keyboardGone.current || mine.current === sent) && isNowhere()",
      "(keyboardGone.current || mine.current === sent)",
    ],
  ],
  "5-back-on-the-button": [
    [
      "src/renderer/src/components/PostgresToolApprovals.tsx",
      "      } else {\n        mine.current = undefined\n",
      "      } else {\n        mine.current = undefined\n        setTimeout(() => focusOn(card.current, '.approval__actions button'), 20)\n",
    ],
  ],
};
const CARD = "src/renderer/src/components/PostgresToolApprovals.tsx";
export const planted = (name: string): Plugin => ({
  enforce: "pre",
  name: "planted",
  transform(code, id) {
    const path = id.replaceAll("\\", "/").split("?")[0]!;
    if (name === "0-before") {
      if (!path.endsWith(CARD)) return undefined;
      console.log("SONDA plantado", name);
      return readFileSync(
        "test/fixtures/before-PostgresToolApprovals.tsx.txt",
        "utf-8"
      );
    }
    let out = code.replaceAll("\r\n", "\n");
    for (const [file, from, to] of PLANTED[name]!) {
      if (path.endsWith(file!)) {
        if (!out.includes(from!)) throw new Error(`${name}: nothing to break`);
        out = out.replace(from!, () => to!);
        console.log("SONDA plantado", name);
      }
    }
    return out === code ? undefined : out;
  },
});
