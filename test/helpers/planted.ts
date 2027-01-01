/* oxlint-disable eslint/class-methods-use-this, eslint/complexity, eslint/curly, eslint/max-classes-per-file, eslint/no-await-in-loop, eslint/no-bitwise, eslint/no-console, eslint/no-empty-function, eslint/no-inline-comments, eslint/no-nested-ternary, eslint/no-plusplus, eslint/no-sequences, eslint/no-shadow, eslint/no-unused-expressions, eslint/no-use-before-define, eslint/no-useless-computed-key, eslint/no-void, eslint/prefer-destructuring, eslint/prefer-named-capture-group, eslint/prefer-template, eslint/require-unicode-regexp, import/consistent-type-specifier-style, promise/always-return, promise/avoid-new, promise/no-nesting, promise/param-names, promise/prefer-catch, react-hooks/exhaustive-deps, react/button-has-type, react/exhaustive-effect-dependencies, react/hooks, react/jsx-no-useless-fragment, react/memo-dependencies, react/no-unstable-nested-components, react/purity, react/refs, react/set-state-in-effect, react/todo, react/use-memo, react/void-use-memo, typescript/consistent-return, typescript/consistent-type-definitions, typescript/no-base-to-string, typescript/no-confusing-void-expression, typescript/no-meaningless-void-operator, typescript/no-non-null-assertion, typescript/no-unnecessary-type-assertion, typescript/no-unsafe-return, typescript/no-unsafe-type-assertion, typescript/prefer-nullish-coalescing, typescript/promise-function-async, typescript/strict-boolean-expressions, typescript/strict-void-return, typescript/use-unknown-in-catch-callback-variable, unicorn/catch-error-name, unicorn/consistent-function-scoping, unicorn/no-array-for-each, unicorn/no-array-sort, unicorn/no-useless-spread, unicorn/no-useless-undefined, unicorn/prefer-add-event-listener, unicorn/prefer-code-point, unicorn/prefer-dom-node-dataset, unicorn/prefer-modern-math-apis, unicorn/prefer-number-properties, unicorn/prefer-query-selector, unicorn/prefer-string-replace-all, unicorn/prefer-ternary, vitest/consistent-test-it, vitest/prefer-import-in-mock, vitest/prefer-strict-equal, vitest/prefer-to-be-falsy, vitest/prefer-to-be-truthy, vitest/require-mock-type-parameters, jsx-a11y/control-has-associated-label, jsx-a11y/no-static-element-interactions -- a proof that is thrown away */

import { existsSync, readFileSync } from "node:fs";

import type { Plugin } from "vite";

const FILES = [
  "src/renderer/src/components/Skills.tsx",
  "src/renderer/src/components/Wiki.tsx",
  "src/renderer/src/keep-keyboard.ts",
];
export const planted = (name: string): Plugin => ({
  enforce: "pre",
  name: "planted",
  transform(_code, id) {
    const path = id.replaceAll("\\", "/").split("?")[0]!;
    const file = FILES.find((one) => path.endsWith(one));
    const at = `test/planted/${name}/${file?.split("/").at(-1)}.txt`;
    if (file === undefined || !existsSync(at)) {
      return null;
    }
    console.log("SONDA plantado", name, file);
    return readFileSync(at, "utf-8");
  },
});
