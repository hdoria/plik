// A live line (docs/adr/0021) through what stands in front of a server that
// people use: the published link, over https, behind Caddy with the site that
// ops/new-client.ts writes, and behind nginx with what the guide says to add.
// Needs Docker and runs only with RUNNER_PROOF=1.
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  appendFileSync,
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Duplex } from "node:stream";
import { buffer } from "node:stream/consumers";
import { setTimeout as pause } from "node:timers/promises";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { siteText } from "../ops/installation";
import type { RunnerLine } from "../src/core/runners/line.ts";
import { Runners } from "../src/core/runners/runners.ts";
import { clientIp } from "../src/server/guard";
import { answerRunner } from "../src/server/runner-door.ts";
import { RunnerLive } from "../src/server/runner-live.ts";
import { certificates } from "./helpers/certificates";

const REPO = path.join(import.meta.dirname, "..");
const PROJECT = `popos-proxies-proof-${process.pid}`;
const IMAGE = `${PROJECT}-link`;
const PROXIES = ["caddy", "nginx"] as const;
type Proxy = (typeof PROXIES)[number];
const KEYS: Record<Proxy, string> = {
  caddy: `popos-runner-${"c".repeat(43)}`,
  nginx: `popos-runner-${"n".repeat(43)}`,
};
// Longer than nginx waits for a word, which is a minute.
const QUIET_MS = 75_000;
const LIFE_MS = 280_000;
const PAIR = "/certificates/leaf.pem /certificates/leaf.key";
// Where a visitor says that they are.
const LIE = "203.0.113.9";
const SAID = 4 * 1024 * 1024;

const read = (file: string): string =>
  readFileSync(path.join(REPO, file), "utf-8");

// The one that new-client.ts starts.
const caddyImage = (): string =>
  /image: (?<image>caddy:\S+)/u.exec(read("deploy/proxy.yaml"))?.groups
    ?.image ?? "";

// What the guide gives to copy.
const nginxPart = (): string =>
  /```nginx\n(?<text>[\s\S]*?)```/u.exec(read("docs/agent-computers.md"))
    ?.groups?.text ?? "";

const docker = (
  args: readonly string[],
  env: Record<string, string> = {}
): string => {
  const { status, stderr, stdout } = spawnSync("docker", args, {
    cwd: REPO,
    encoding: "utf-8",
    env: { ...process.env, ...env },
    timeout: 300_000,
  });
  if (status !== 0) {
    throw new Error(stderr.slice(-3000) || stdout.slice(-3000));
  }
  return stdout.trim();
};

// What came until there is this much.
const firstOf = async (from: Duplex, bytes: number): Promise<Buffer> => {
  const parts: Uint8Array[] = [];
  let had = 0;
  for await (const part of from.iterator({ destroyOnReturn: false })) {
    if (part instanceof Uint8Array) {
      parts.push(part);
      had += part.length;
    }
    if (had >= bytes) {
      break;
    }
  }
  return Buffer.concat(parts);
};

const lineTo = async (line: RunnerLine, to: string): Promise<Duplex> => {
  const { live } = await line.ask({ env: "one", op: "attach", to }, "code", {
    ms: 30_000,
  });
  if (live === undefined) {
    throw new Error("No line");
  }
  return live;
};

const backOf = async (echo: Duplex, words: string): Promise<string> => {
  echo.write(words);
  return String(await firstOf(echo, words.length));
};
const answers = async (echo: Duplex, words: string): Promise<void> => {
  await expect(backOf(echo, words)).resolves.toBe(words);
};

// How it was over: whether all that came before did.
const closed = async (live: Duplex): Promise<"cut" | "ended"> => {
  live.resume();
  if (!live.closed) {
    await once(live, "close");
  }
  return live.readableEnded ? "ended" : "cut";
};

describe.runIf(process.env.RUNNER_PROOF === "1")(
  "a live line behind a proxy",
  () => {
    const runners = new Runners();
    const files = mkdtempSync(path.join(tmpdir(), "popos-proxies-"));
    let server: Server;
    let env: Record<string, string>;
    // What the server makes of a request that only asks for that.
    const came: { from: string; path: string; scheme: string }[] = [];
    // Open since the start, with nothing said on it.
    const quiet = new Map<Proxy, { live: Duplex; since: number }>();

    const compose = (args: readonly string[]): string =>
      docker(
        [
          "compose",
          "--file",
          "test/fixtures/runner-proxies.yaml",
          "--project-name",
          PROJECT,
          ...args,
        ],
        env
      );

    beforeAll(async () => {
      const runnerOf = async (tried: string): Promise<string | undefined> =>
        await Promise.resolve(PROXIES.find((one) => KEYS[one] === tried));
      server = createServer((req, res) => {
        const at = new URL(req.url ?? "/", "http://x");
        if (req.headers["x-proof"] !== undefined) {
          came.push({
            from: clientIp(req, true),
            path: at.pathname,
            scheme: String(req.headers["x-forwarded-proto"]),
          });
          res.end();
          return;
        }
        void answerRunner({ runnerOf, runners }, req, res, at);
      });
      const live = new RunnerLive({ runnerOf, runners });
      server.on("upgrade", (req, socket, head) => {
        live.upgrade(req, socket, head);
      });
      server.listen(0, "0.0.0.0");
      await once(server, "listening");
      const at = server.address();
      const here = `popos-proof:${typeof at === "object" ? at?.port : ""}`;

      // The link is another user than who makes it, and only Docker for Mac lets
      // that one in anyway.
      chmodSync(files, 0o755);
      certificates(files, ["caddy.example", "nginx.example"]);
      writeFileSync(
        path.join(files, "Caddyfile"),
        siteText("proof", "caddy.example", "internal")
          .replace("tls internal", `tls ${PAIR}`)
          .replace("popos-proof:7337", here)
      );
      writeFileSync(
        path.join(files, "nginx.conf"),
        `server {
  listen 443 ssl;
  server_name nginx.example;
  ssl_certificate /certificates/leaf.pem;
  ssl_certificate_key /certificates/leaf.key;
  ${nginxPart().replaceAll("127.0.0.1:7337", here)}
}`
      );
      env = {
        CADDY_IMAGE: caddyImage(),
        CADDY_KEY: KEYS.caddy,
        NGINX_KEY: KEYS.nginx,
        POPOS_RUNNER_LINK_IMAGE: IMAGE,
        PROOF_FILES: files,
      };
      const from = "docker/runner/Dockerfile";
      docker(["build", "-f", from, "--target", "link", "-t", IMAGE, "."]);
      compose(["up", "--detach"]);
      await Promise.all(
        PROXIES.map(async (proxy) => {
          const line = runners.line(proxy);
          try {
            await vi.waitUntil(
              () =>
                line.boxes.map((box) => box.standing).join(",") === "closed",
              { interval: 200, timeout: 60_000 }
            );
          } catch {
            // None of them writes a key, and the ones here are made up.
            const said = compose("logs --no-color --tail 20".split(" "));
            throw new Error(`Nothing came by ${proxy}\n${said.slice(-6000)}`);
          }
          await line.ask({ env: "one", lifeMs: LIFE_MS, op: "open" }, "code", {
            ms: 30_000,
          });
          const echo = await lineTo(line, "echo");
          await backOf(echo, "hello");
          quiet.set(proxy, { live: echo, since: Date.now() });
        })
      );
    }, 400_000);

    afterAll(() => {
      runners.stop();
      server.closeAllConnections();
      server.close();
      compose(["down", "--volumes", "--timeout", "2"]);
      docker(["image", "rm", IMAGE]);
      rmSync(files, { recursive: true });
    }, 120_000);

    describe.each(PROXIES)("%s", (proxy) => {
      const line = runners.line(proxy);

      it("passes each word as it comes, and as many bytes as there are", async () => {
        const echo = await lineTo(line, "echo");
        // Each only after the one before came back, so none waits for more.
        for (let n = 0; n < 50; n += 1) {
          // oxlint-disable-next-line no-await-in-loop -- one after the other
          await answers(echo, `click ${n}`);
        }
        const large = Buffer.alloc(8 * 1024 * 1024, "popos");
        echo.write(large);
        const back = await firstOf(echo, large.length);
        expect(large.equals(back)).toBeTruthy();
        echo.destroy();
      }, 60_000);

      it("gives all that was sent before an end", async () => {
        const said = await lineTo(line, "say");
        await expect(buffer(said)).resolves.toHaveLength(SAID);
      }, 60_000);

      // A proxy chooses by the path with its slashes joined and may pass it on as
      // it came, so the part for the runner also gets what is for the others.
      it("says itself where a request is from, whatever the visitor says", async () => {
        came.length = 0;
        const paths = ["/runner/x", "//runner/pair", "//runner/live"];
        const asks = `for (const path of ${JSON.stringify(paths)}) {
          const headers = { "x-forwarded-for": "${LIE}", "x-forwarded-proto": "http", "x-proof": "1" };
          await fetch("https://${proxy}.example" + path, { headers, signal: AbortSignal.timeout(10000) });
        }`;
        const node = ["node", "--input-type=module", "--eval", asks];
        // The server that answers it is in this process, which has to go on.
        const asking = spawn(
          "docker",
          ["exec", `${PROJECT}-link-${proxy}-1`, ...node],
          { stdio: "ignore", timeout: 40_000 }
        );
        await expect(once(asking, "close")).resolves.toStrictEqual([0, null]);
        expect(came.map((one) => one.path)).toStrictEqual([
          "/runner/x",
          "/pair",
          "/live",
        ]);
        expect(came.map((one) => one.from)).not.toContain(LIE);
        expect(new Set(came.map((one) => one.scheme))).toStrictEqual(
          new Set(["https"])
        );
      }, 60_000);

      it("goes on beside others that nobody reads", async () => {
        const unread = await Promise.all(
          Array.from({ length: 5 }, async () => await lineTo(line, "pour"))
        );
        const echo = await lineTo(line, "echo");
        await pause(3000);
        await answers(echo, "still here");
        expect(unread.map((one) => one.destroyed)).not.toContain(true);
        const state = "{{.State.OOMKilled}} {{.RestartCount}}";
        const name = `${PROJECT}-${proxy}-1`;
        expect(docker(["inspect", "--format", state, name])).toBe("false 0");
        for (const one of [echo, ...unread]) {
          one.destroy();
        }
      }, 60_000);
    });

    it("stays open through more than a minute with nothing to say", async () => {
      expect(quiet.size).toBe(PROXIES.length);
      await Promise.all(
        [...quiet.values()].map(async ({ live, since }) => {
          await pause(Math.max(0, since + QUIET_MS - Date.now()));
          await answers(live, "and still here");
        })
      );
    }, 120_000);

    // As ops/new-client.ts does for another company of the same machine. nginx
    // leaves what is open to end by itself, and Caddy may close it.
    it("is had again at once after another site joins the proxy", async () => {
      const reload = "caddy reload --config /etc/caddy/Caddyfile".split(" ");
      const others = siteText("other", "other.example", "internal");
      appendFileSync(
        path.join(files, "Caddyfile"),
        others.replace("tls internal", `tls ${PAIR}`)
      );
      const caddy = quiet.get("caddy");
      const nginx = quiet.get("nginx");
      if (caddy === undefined || nginx === undefined) {
        throw new Error("No line");
      }
      compose(["exec", "-T", "caddy", ...reload]);
      compose(["exec", "-T", "nginx", "nginx", "-s", "reload"]);
      await expect(closed(caddy.live)).resolves.toBe("cut");
      await answers(nginx.live, "as before");
      await Promise.all(
        PROXIES.map(async (proxy) => {
          const live = await lineTo(runners.line(proxy), "echo");
          await answers(live, "again");
          quiet.set(proxy, { live, since: Date.now() });
        })
      );
    }, 60_000);

    it("is cut when the proxy goes, and is had again once it is back", async () => {
      for (const proxy of PROXIES) {
        compose(["kill", proxy]);
      }
      await Promise.all(
        [...quiet.values()].map(async ({ live }) => {
          await expect(closed(live)).resolves.toBe("cut");
        })
      );
      compose(["start", ...PROXIES]);
      // The environment is the same one.
      await Promise.all(
        PROXIES.map(async (proxy) => {
          const echo = await vi.waitFor(
            async () => await lineTo(runners.line(proxy), "echo"),
            { interval: 500, timeout: 45_000 }
          );
          await answers(echo, "back");
        })
      );
    }, 90_000);
  }
);
