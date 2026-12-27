// A test chooses its server's port before the server opens it, and some restart the server on it. Meanwhile other test
// files run, each in a process of its own.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { connect, createServer } from "node:net";
import path from "node:path";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import { freePort } from "./helpers/postgres-proof";

const listen = async (port: number): Promise<number> => {
  const server = createServer().listen(port, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(() => {
    server.close();
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("no port");
  }
  return address.port;
};

const connectTo = async (port: number): Promise<number> => {
  const socket = connect(port, "127.0.0.1");
  await once(socket, "connect");
  onTestFinished(() => {
    socket.destroy();
  });
  return socket.localPort ?? 0;
};

const times = async (
  count: number,
  one: () => Promise<number>
): Promise<number[]> =>
  await Promise.all(Array.from({ length: count }, async () => await one()));

// Another test's process: it takes a port, says which and stays. Every search starts at the same place.
const otherTest = async (
  start: number
): Promise<{ end: () => Promise<void>; port: number }> => {
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `import { runnerImport } from "vite";
      const { module } = await runnerImport("./test/helpers/postgres-proof.ts", { configFile: false });
      Math.random = () => ${start};
      console.log("port " + (await module.freePort()));
      process.stdin.resume();`,
    ],
    {
      cwd: path.join(import.meta.dirname, ".."),
      stdio: ["pipe", "pipe", "inherit"],
    }
  );
  const gone = once(child, "exit");
  onTestFinished(() => {
    child.kill();
  });
  let said = "";
  child.stdout.setEncoding("utf-8").on("data", (text: string) => {
    said += text;
  });
  await vi.waitUntil(
    () => /^port \d+$/mu.test(said) || child.exitCode !== null,
    30_000
  );
  return {
    end: async () => {
      child.stdin.end();
      await gone;
    },
    port: Number(/^port (?<port>\d+)$/mu.exec(said)?.groups?.port),
  };
};

describe("a port chosen for a test", () => {
  it("is not one the system gives to a connection or to whoever listens on any port", async () => {
    const open = await listen(0);
    // Asked for first: macOS gives them in increasing order, so later ones would be higher whatever freePort did.
    const bySystem = [
      ...(await times(20, async () => await listen(0))),
      ...(await times(20, async () => await connectTo(open))),
    ];
    const given = await times(20, freePort);
    expect(new Set(given).size).toBe(20);
    expect(Math.max(...given)).toBeLessThan(Math.min(...bySystem));
  });

  it("is not another running test's, nor one where something listens", async () => {
    const start = Math.random();
    vi.spyOn(Math, "random").mockReturnValue(start);
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    const other = await otherTest(start);
    expect(other.port).toBeGreaterThan(0);
    const next = await freePort();
    expect(next).not.toBe(other.port);
    // Both did look from the same place on, maybe around the end of the range.
    const apart = Math.abs(next - other.port);
    expect(Math.min(apart, 12_768 - apart)).toBeLessThan(200);

    // That test ended, and left a server on its port.
    await other.end();
    await listen(other.port);
    await expect(freePort()).resolves.not.toBe(other.port);
  }, 60_000);
});
