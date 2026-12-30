// How test/lost-requests.test.ts runs the files beside this one, whose setups
// fail on purpose: as those of the proof, but with a browser that is not one.
import path from "node:path";

import { defineConfig } from "vitest/config";

const here = import.meta.dirname;

export default defineConfig({
  resolve: { alias: { playwright: path.join(here, "browser.ts") } },
  root: here,
  test: {
    cache: false,
    disableConsoleIntercept: true,
    env: { POSTGRES_PROOF: "1" },
    fileParallelism: false,
    include: ["in-*.ts"],
    setupFiles: [path.join(here, "../../helpers/lost-requests.ts")],
  },
});
