// How long a desktop gives its files to come back (src/runner/desk/keeping.ts).
// The program that puts them back is one that never ends here. The real one is
// in runner-desk-docker.test.ts.
import { once } from "node:events";
import { connect, createServer } from "node:net";

import { afterEach, expect, test, vi } from "vitest";

import { bring } from "../src/runner/desk/keeping.ts";
import { BOX_LIMITS } from "../src/runner/protocol.ts";

const FOREVER = "setInterval(() => {}, 1000)";

vi.mock(import("node:child_process"), async (original) => {
  const real = await original();
  const spawn = new Proxy(real.spawn, {
    apply: (target, self, [program, , o]: unknown[]): unknown =>
      Reflect.apply(target, self, [program, ["-e", FOREVER], o]),
  });
  return { ...real, spawn };
});

afterEach(() => {
  vi.useRealTimers();
});

test("says that files took too long, not that they are bad", async () => {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const at = server.address();
  if (at === null || typeof at === "string") {
    throw new Error("No port");
  }
  const link = connect(at.port, "127.0.0.1");
  await once(link, "connect");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const said = bring(100, link);
  vi.advanceTimersByTime(BOX_LIMITS.keepMs);
  await expect(said).resolves.toBe("timeout");
  link.destroy();
  server.close();
});
