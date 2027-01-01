/* oxlint-disable eslint/no-console, eslint/no-constant-condition, react/exhaustive-effect-dependencies, typescript/no-meaningless-void-operator, eslint/no-await-in-loop, eslint/prefer-template, eslint/curly, import/newline-after-import, vitest/expect-expect, vitest/padding-around-test-blocks, typescript/no-confusing-void-expression, typescript/no-unsafe-type-assertion -- a proof that is thrown away */
import { readFileSync } from "node:fs";

import type { Plugin } from "vite";

const FILE = "src/renderer/src/components/WikiCapture.tsx";
export const planted = (name: string): Plugin => ({
  enforce: "pre",
  name: "planted",
  transform(_code, id) {
    const path = id.replaceAll("\\", "/").split("?")[0]!;
    if (!path.endsWith(FILE)) {
      return null;
    }
    console.log("SONDA plantado", name);
    return readFileSync(
      FILE.replace("WikiCapture.tsx", `wiki-capture-${name}.tsx`),
      "utf-8"
    );
  },
});
