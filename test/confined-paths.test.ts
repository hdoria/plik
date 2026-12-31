import { expect, test } from "vitest";

import { read, unlisted } from "./helpers/workflow-paths.ts";

const WORKFLOW = ".github/workflows/confined.yml";

test("the subscription programs' tests run when anything they load changes", () => {
  // In the server's container, and on a Mac.
  const commands = read(WORKFLOW).match(/npx vitest run .+/gu) ?? [];
  const tests = commands.flatMap(
    (command) => command.match(/test\/[\w-]+\.test\.ts/gu) ?? []
  );
  // Each of these is built apart and runs inside the container.
  const drivers = tests.flatMap((file) =>
    (read(file).match(/(?<=serverContainer\(")[\w.-]+/gu) ?? []).map(
      (driver) => `test/helpers/${driver}`
    )
  );
  expect(tests).toHaveLength(10);
  expect(drivers).toHaveLength(6);
  expect(
    unlisted(WORKFLOW, [...tests, ...drivers, "test/helpers/plan-program.ts"])
  ).toStrictEqual([]);
});
