// The first message of a thread deleted for good while a phone has the thread open. Only the desktop's own Tucano
// deletes one like that: here is its core, behind the door it opens to the phones at home (home-link.ts), with the
// Android app's own Store and Link. The iPhone's Core goes through the same on a Mac, with IPHONE_PROOF=1.
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { HomeLink } from "../src/main/home-link";
import type { HomeCore } from "../src/main/home-link";
import { makeCertificate } from "../src/main/self-signed";
import type { Person } from "../src/shared/types";
import { bootCore, Port } from "./helpers/core";
import type { Client } from "./helpers/core";
import { iphone, isMac } from "./helpers/iphone-core";
import { phoneApp } from "./helpers/phone-app";
import type { PhoneStore } from "./helpers/phone-app";

const KEY = `p_${"k".repeat(43)}`;
const OWNER: Person = {
  about: "",
  id: "",
  name: "Ana",
  role: "owner",
};
const SOON = { interval: 20, timeout: 20_000 };
const GONE = "A thread não está mais aqui, e a resposta não foi enviada.";
const nothing = { docs: [], images: [] };

const { TLS } = vi.hoisted(() => ({ TLS: "NODE_TLS_REJECT_UNAUTHORIZED" }));
const checked = process.env[TLS];
let desktop: Client;
let door: HomeLink;
let port = 0;
let phone: PhoneStore;
let fingerprint = "";
let channel = "";

beforeAll(async () => {
  const core = await bootCore({ seed: false });
  desktop = core.connect();
  const parent: unknown = Reflect.get(process, "parentPort");
  if (!(parent instanceof Port)) {
    throw new TypeError("The core has no parent");
  }
  const opened: HomeCore = {
    auth: async (key) => await Promise.resolve(key === KEY ? OWNER : undefined),
    dataDir: () => core.dataDir,
    deviceKey: async () => await Promise.resolve(KEY),
    docFile: vi.fn<HomeCore["docFile"]>(),
    open: (_person, hear) => {
      const line = new Port(hear);
      parent.emit("message", { data: null, ports: [line] });
      return {
        close: () => {
          line.close();
        },
        post: (data) => {
          line.emit("message", { data });
        },
      };
    },
  };
  const tls = makeCertificate("Tucano", ["localhost"]);
  ({ fingerprint } = tls);
  const folder = mkdtempSync(path.join(tmpdir(), "phone-door-"));
  door = new HomeLink({
    codesFile: path.join(folder, "codes.json"),
    core: () => opened,
    tls,
  });
  port = await door.start(47_490, "127.0.0.1");
  // The phone checks the certificate by its fingerprint, in code of the system's that isn't here.
  process.env[TLS] = "0";
  const { Store } = await phoneApp();
  phone = new Store(
    { id: randomUUID(), origin: `https://127.0.0.1:${port}`, pin: null },
    KEY
  );
  phone.start();
  await vi.waitUntil(() => phone.phase === "live", SOON);
}, 60_000);

/** Says something as the desktop's owner, and waits for it on the phone. */
const say = async (text: string, threadId?: string): Promise<string> => {
  await desktop.call("sendMessage", {
    conversationId: channel,
    text,
    ...(threadId === undefined ? {} : { threadId }),
  });
  return await vi.waitUntil(
    () => [...phone.messages.values()].find((m) => m.text === text)?.id,
    SOON
  );
};
/** What people said there: with no agent in the team, the server says so after each message. */
const rows = (thread: string | null): string[] =>
  phone
    .rows(channel, thread)
    .filter(({ author }) => author.kind === "person")
    .map(({ id }) => id);
/** The words the server has in the channel, outside its threads. */
const written = async (): Promise<string[]> => {
  const { messages } = await desktop.call<{
    messages: {
      author: { kind: string };
      conversationId: string;
      text: string;
      threadId?: string;
    }[];
  }>("snapshot");
  return messages
    .filter(
      (m) =>
        m.conversationId === channel &&
        (m.threadId ?? "") === "" &&
        m.author.kind === "person"
    )
    .map(({ text }) => text);
};

let other = "";
let root = "";
let reply = "";
beforeEach(async () => {
  channel = await desktop.call<string>("createChannel", {
    name: `c-${randomUUID().slice(0, 8)}`,
  });
  await vi.waitUntil(() => phone.conversation(channel) !== null, SOON);
  other = await say(`Another one ${channel}`);
  root = await say(`The first one ${channel}`);
  reply = await say(`Its reply ${channel}`, root);
  phone.problem = null;
});

afterAll(async () => {
  phone.close();
  await door.stop();
  if (checked === undefined) {
    // oxlint-disable-next-line typescript/no-dynamic-delete -- back to how it was
    delete process.env[TLS];
  } else {
    process.env[TLS] = checked;
  }
});

test("the thread on the phone shows nothing, never the channel, and says that it is gone", async () => {
  expect([rows(root), rows(null)]).toStrictEqual([
    [root, reply],
    [other, root],
  ]);
  await desktop.call("deleteMessage", { messageId: root });
  await vi.waitUntil(() => phone.messageById(root) === null, SOON);
  expect([
    rows(root),
    rows(null),
    phone.threadStanding(channel, root),
  ]).toStrictEqual([[], [other], "gone"]);
  await phone.reload();
  expect(phone.threadStanding(channel, root)).toBe("looking");
  await expect(phone.lookForThread(channel, root)).resolves.toBe("gone");
  await expect(phone.lookForThread(channel, other)).resolves.toBe("here");
});

test("a reply written while it went stays on the phone", async () => {
  await desktop.call("deleteMessage", { messageId: root });
  await vi.waitUntil(() => phone.messageById(root) === null, SOON);
  phone.enqueue(channel, root, "too late", nothing, null);
  await vi.waitUntil(() => phone.problem !== null, SOON);
  expect(phone.problem).toBe(GONE);
  expect(phone.offline.pending.map((p) => [p.text, p.state])).toStrictEqual([
    ["too late", "failed"],
  ]);
  await expect(written()).resolves.toStrictEqual([`Another one ${channel}`]);
});

test("a reply that waited for the line stays too, and one to a thread still there goes", async () => {
  await door.stop();
  await vi.waitUntil(() => phone.phase === "offline", SOON);
  phone.enqueue(channel, root, "written with no line", nothing, null);
  phone.enqueue(channel, other, "to one still there", nothing, null);
  await desktop.call("deleteMessage", { messageId: root });
  await door.start(port, "127.0.0.1");
  await vi.waitUntil(() => rows(other).length === 2, SOON);
  expect([phone.problem, rows(root)]).toStrictEqual([GONE, []]);
  expect(phone.offline.pending.map(({ text }) => text)).toContain(
    "written with no line"
  );
  await expect(written()).resolves.toStrictEqual([`Another one ${channel}`]);
}, 60_000);

test.runIf(isMac && process.env.IPHONE_PROOF === "1")(
  "the iPhone's Core shows nothing of it either",
  async () => {
    const link = `tucano://connect?url=${encodeURIComponent(`https://127.0.0.1:${port}`)}&token=${KEY}&fp=${fingerprint}`;
    const said = await iphone("LiveThreadTests", { TUCANO_TEST_THREAD: link });
    expect(said).toContain("Test run with 1 test in 1 suite passed");
  },
  300_000
);
