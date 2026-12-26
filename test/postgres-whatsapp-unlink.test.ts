// An offline number is disconnected or removed while its permissions change: the server opens the device's saved
// session to clear it, and checks the number again before it does. Real PostgreSQL and the server's own service; only
// the link program is simulated. Runs only with POSTGRES_PROOF=1.
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { Pool } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { PostgresAgents } from "../src/core/postgres/agents";
import { PostgresChat } from "../src/core/postgres/chat";
import { transaction } from "../src/core/postgres/transaction";
import { WhatsAppAdmin } from "../src/core/postgres/whatsapp-admin";
import { WhatsAppStore } from "../src/core/postgres/whatsapp-store";
import type {
  PostgresChatPages,
  PostgresMethod,
} from "../src/server/postgres-chat";
import { PostgresWhatsApp } from "../src/server/postgres-whatsapp";
import { L } from "../src/shared/lang";
import type { Method } from "../src/shared/rpc";
import type { WhatsAppNumber } from "../src/shared/whatsapp";
import {
  cleanProof,
  defaultRevocations,
  discardRevocations,
  FIXTURE,
  loadProof,
  prepareProof,
  revocationsOf,
  startInstallation,
} from "./helpers/postgres-proof";

const PROOF = process.env.POSTGRES_PROOF === "1";
const SOON = { interval: 25, timeout: 10_000 };
const NUMBER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PHONE = "10000000005";
const CHAT = "101@lid";
type Unlink = "whatsappDisconnect" | "whatsappRemove";

describe.skipIf(!PROOF)("unlinking an offline WhatsApp number", () => {
  let root = "";
  let device = "";
  let pool: Pool;
  let agents: PostgresAgents;
  let events: PostgresChat;
  let admin: WhatsAppAdmin;
  let service: PostgresWhatsApp;
  const methods = new Map<Method, PostgresMethod>();
  const tell = vi.fn<PostgresChatPages["tell"]>();

  const marker = (name: string): string => path.join(device, name);
  const commands = (): string[] =>
    readFileSync(marker("commands"), "utf-8").split("\n");

  const stored = async (): Promise<WhatsAppNumber | undefined> => {
    const { numbers } = await admin.state(FIXTURE.owner);
    return numbers[0];
  };

  const unlink = async (method: Unlink): Promise<unknown> => {
    const { revision } = (await stored()) ?? {};
    return await methods.get(method)?.({
      now: Date.now(),
      params: { id: NUMBER, revision },
      person: { about: "", id: "admin", name: "Administrator", role: "admin" },
    });
  };

  /** Asks to unlink, and does `change` after the first check, with the saved session still opening. */
  const unlinkDuring = async (
    method: Unlink,
    change: () => Promise<unknown>
  ): Promise<unknown> => {
    writeFileSync(marker("hold"), "");
    const [asked, changed] = await Promise.allSettled([
      unlink(method),
      (async () => {
        try {
          await vi.waitUntil(() => existsSync(marker("opening")), SOON);
          await change();
        } finally {
          rmSync(marker("hold"));
        }
      })(),
    ]);
    if (changed.status === "rejected") {
      throw changed.reason;
    }
    return asked.status === "rejected" ? asked.reason : asked.value;
  };

  const archive = async (): Promise<void> => {
    await agents.archive(FIXTURE.owner, "reader", true);
  };
  const demote = async (): Promise<void> => {
    await pool.query("UPDATE people SET role = 'member' WHERE id = 'admin'");
  };

  beforeAll(async () => {
    root = mkdtempSync(path.join(tmpdir(), "pg-whatsapp-unlink-"));
    await prepareProof(root);
    const [alpha] = loadProof(root);
    if (alpha === undefined) {
      throw new Error("no installation to test on");
    }
    pool = await startInstallation(alpha);
    events = new PostgresChat(pool, {
      deliver: () => {
        // Nobody is told.
      },
      revocations: revocationsOf(alpha),
    });
    agents = new PostgresAgents(pool, events);
    admin = new WhatsAppAdmin(pool, [NUMBER]);
    await pool.query(
      "INSERT INTO people (id, name, role, created_at) VALUES ('admin', 'Administrator', 'admin', 1)"
    );
    await pool.query(
      "INSERT INTO agents (id, name, handle, created_at, updated_at) VALUES ('reader', 'Reader', 'reader', 1, 1)"
    );
  }, 300_000);

  beforeEach(async () => {
    device = mkdtempSync(path.join(realpathSync(tmpdir()), "pg-wa-device-"));
    const fake = readFileSync(
      path.join(import.meta.dirname, "helpers", "postgres-whatsapp-fake.mjs"),
      "utf-8"
    );
    const bin = marker("link.mjs");
    writeFileSync(bin, `#!${process.execPath}\n${fake}`, { mode: 0o700 });
    writeFileSync(marker("saved-phone"), PHONE);
    writeFileSync(marker("commands"), "");

    await pool.query("DELETE FROM whatsapp_numbers");
    await pool.query("UPDATE agents SET archived_at = NULL");
    await pool.query("UPDATE people SET role = 'admin' WHERE id = 'admin'");
    await admin.add(FIXTURE.owner, {
      description: "",
      kind: "qr",
      name: "Support",
    });
    await admin.paired(NUMBER, PHONE);
    await transaction(pool, async (c) => {
      await new WhatsAppStore(c).upsertChat(NUMBER, { id: CHAT });
    });
    await admin.setAccess(FIXTURE.owner, {
      access: [{ agentId: "reader", chat: CHAT, level: "read", send: "ask" }],
      id: NUMBER,
    });

    methods.clear();
    tell.mockClear();
    service = new PostgresWhatsApp(
      {
        register: (method, answer) => {
          methods.set(method, answer);
        },
        tell,
      },
      pool,
      {
        bin,
        sessions: [
          {
            databaseUrl: `postgresql://wa_${NUMBER.replaceAll("-", "")}:fixture@127.0.0.1/example`,
            installationId: "11111111-1111-4111-8111-111111111111",
            numberId: NUMBER,
          },
        ],
      }
    );
  });

  afterEach(async () => {
    await service.stop();
    rmSync(device, { recursive: true });
  });

  afterAll(async () => {
    await events?.idle();
    await pool?.end();
    if (root !== "") {
      if (existsSync(path.join(root, "proof.json"))) {
        await cleanProof(root);
      }
      discardRevocations(defaultRevocations(root));
    }
  }, 120_000);

  it.each<[Unlink, string | undefined]>([
    ["whatsappDisconnect", "Support"],
    ["whatsappRemove", undefined],
  ])(
    "%s says that the permissions changed meanwhile, and deletes nothing",
    async (method, left) => {
      const before = await stored();
      await expect(unlinkDuring(method, archive)).resolves.toMatchObject({
        code: "changed",
        message: L("shared.whatsapp.changed"),
      });

      expect(readFileSync(marker("saved-phone"), "utf-8")).toBe(PHONE);
      expect(commands()).not.toContain("logout");
      const after = await stored();
      expect(after).toMatchObject({
        access: [],
        name: "Support",
        phone: PHONE,
      });
      expect(after?.revision).not.toBe(before?.revision);
      // The other screens still hear that there is something to read again.
      await vi.waitFor(() => {
        expect(tell).toHaveBeenCalledWith({ type: "whatsapp" }, FIXTURE.owner);
      }, SOON);

      // With what the number is now, it goes through.
      await unlink(method);
      expect(existsSync(marker("saved-phone"))).toBeFalsy();
      expect(commands().filter((c) => c === "logout")).toHaveLength(1);
      const cleared = await stored();
      expect(cleared?.phone).toBeUndefined();
      expect(cleared?.name).toBe(left);
    },
    60_000
  );

  it.each([
    ["the number is as it was", demote],
    [
      "the number changed too",
      async () => {
        await archive();
        await demote();
      },
    ],
  ])(
    "says nothing of the number to who stopped being an admin meanwhile, when %s",
    async (_, change) => {
      await expect(
        unlinkDuring("whatsappRemove", change)
      ).resolves.toMatchObject({
        code: undefined,
        message: L("core.whatsapp.qr.iCouldNotConnectToWhatsapp"),
      });
      expect(readFileSync(marker("saved-phone"), "utf-8")).toBe(PHONE);
      expect(commands()).not.toContain("logout");
      await expect(stored()).resolves.toMatchObject({
        name: "Support",
        phone: PHONE,
      });
    },
    60_000
  );

  it.each([
    ["the saved session is of another phone", "saved-phone", "10000000006"],
    ["the device keeps its session", "refuse", "logout"],
  ])(
    "says only that it didn't work when %s",
    async (_, name, content) => {
      writeFileSync(marker(name), content);
      await expect(unlink("whatsappRemove")).rejects.toMatchObject({
        code: undefined,
        message: L("core.whatsapp.qr.iCouldNotConnectToWhatsapp"),
      });
      expect(existsSync(marker("saved-phone"))).toBeTruthy();
      await expect(stored()).resolves.toMatchObject({
        name: "Support",
        phone: PHONE,
      });
    },
    60_000
  );
});
