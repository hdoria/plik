// The published Claude Code and Codex held on a Mac (docs/adr/0012), as the
// server runs them: signed in, asked, and signed out, with a stand-in for their
// provider and no account of anyone's. Runs only on a Mac, with CLAUDE_PROGRAM
// and CODEX_PROGRAM, the paths of the published programs for it
// (test/helpers/plan-program.ts fetches them).
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Confine } from "../src/core/engines/confined";
import { PlanAccounts } from "../src/core/engines/plan-accounts";
import type { PlanAccount } from "../src/core/engines/plan-accounts";
import type { PlanRound } from "../src/core/engines/plan-round";
import { seatbelt } from "../src/core/engines/seatbelt";
import { FakeAnthropic } from "./helpers/anthropic-itself";
import { certificates } from "./helpers/certificates";
import { programs } from "./helpers/fake-claude";
import { FakeOpenAi } from "./helpers/openai-itself";
import { inForce, taken } from "./helpers/plan-folders";

vi.setConfig({ testTimeout: 60_000 });

const claude = process.env.CLAUDE_PROGRAM ?? "";
const codex = process.env.CODEX_PROGRAM ?? "";
const mac = process.platform === "darwin";
const never = new AbortController().signal;

let dir = "";
let accounts: PlanAccounts;

// Goes to the stand-in, and trusts its authority.
const towards =
  (base: Confine, proxy: string): Confine =>
  async (reach, args) => {
    // The stand-in is on this machine too.
    const here = [...(reach.out?.here ?? []), proxy];
    const out = { ...reach.out, here };
    const command = await base({ ...reach, out }, args);
    const authority = path.join(reach.folders[1] ?? "", "test-ca.pem");
    copyFileSync(path.join(dir, "ca.pem"), authority);
    return command === null
      ? null
      : {
          args: [
            `ALL_PROXY=${proxy}`,
            `HTTPS_PROXY=${proxy}`,
            `https_proxy=${proxy}`,
            // The server's list of tools is on this machine.
            "NO_PROXY=127.0.0.1",
            `CODEX_CA_CERTIFICATE=${authority}`,
            `NODE_EXTRA_CA_CERTS=${authority}`,
            command.file,
            ...command.args,
          ],
          file: "/usr/bin/env",
        };
  };

const round = (model: string): PlanRound => ({
  effort: "low",
  lookups: [],
  maxOutputTokens: 1000,
  model,
  still: async () => await Promise.resolve(true),
  system: "You are Clio.",
  tools: [],
  turns: [{ role: "user", text: "hello" }],
});

const make = (proxy: string): PlanAccounts =>
  new PlanAccounts({
    confine: towards(seatbelt(path.join(dir, "server.key")), proxy),
    dir: path.join(dir, "accounts"),
    memoryMb: 1024,
    processes: 1,
    programs: programs({ claude: () => claude, codex: () => codex }),
  });

const waiting = async (of: PlanAccount): Promise<string> => {
  accounts.signIn(of, taken());
  await vi.waitFor(
    () => {
      expect(accounts.signInNow(of.id)?.state).toBe("waiting");
    },
    { timeout: 30_000 }
  );
  return accounts.signInNow(of.id)?.attempt ?? "";
};

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "popos-official-"));
  writeFileSync(path.join(dir, "server.key"), "THE-KEY", { mode: 0o600 });
  certificates(dir, [
    "api.anthropic.com",
    "platform.claude.com",
    "claude.ai",
    "chatgpt.com",
    "auth.openai.com",
  ]);
});
afterEach(async () => {
  await accounts.close();
  await rm(dir, { force: true, recursive: true });
});

describe.runIf(mac && claude !== "")("the published Claude Code", () => {
  const of = { id: "one", provider: "anthropic" } as const;

  it("signs in, answers and signs out, with its sign-in in its folder alone", async () => {
    const anthropic = new FakeAnthropic();
    accounts = make(await anthropic.proxied(dir));
    await accounts.open([{ ...of, signedInAt: null }]);
    const attempt = await waiting(of);
    const page = accounts.signInNow(of.id);
    const url = page !== undefined && "url" in page ? page.url : "";
    // The page gives the code with what the program put in its address. With
    // anything else the program goes on waiting.
    const code = `CODE#${/\?z-(?<state>.+)$/u.exec(url)?.groups?.state ?? ""}`;
    await expect(accounts.code(of.id, attempt, code)).resolves.toStrictEqual({
      plan: "max",
    });
    const folder = path.join(dir, "accounts", of.id);
    expect(readdirSync(inForce(folder))).toContain(".credentials.json");
    await expect(
      accounts.answer(of, round("claude-sonnet-5-6"), never)
    ).resolves.toMatchObject({ end: "completed", ok: true, text: "Hi!" });
    await accounts.remove(of);
    expect(existsSync(folder)).toBeFalsy();
    expect(anthropic.asked.map((a) => a.url)).toContain(
      "/v1/oauth/token/revoke"
    );
  });
});

describe.runIf(mac && codex !== "")("the published Codex", () => {
  const of = { id: "one", provider: "openai" } as const;

  it("shows its page, answers and signs out", async () => {
    const openai = new FakeOpenAi();
    openai.allows = "plus";
    accounts = make(await openai.proxied(dir));
    await accounts.open([{ ...of, signedInAt: null }]);
    accounts.signIn(of, taken());
    await vi.waitFor(
      () => {
        expect(accounts.signInNow(of.id)?.state).toBe("done");
      },
      { timeout: 30_000 }
    );
    const folder = path.join(dir, "accounts", of.id);
    expect(readdirSync(inForce(folder))).toContain("auth.json");
    await expect(
      accounts.answer(of, round("gpt-6.2-sol"), never)
    ).resolves.toMatchObject({ end: "completed", ok: true, text: "Hi!" });
    await accounts.remove(of);
    expect(existsSync(folder)).toBeFalsy();
  });
});
