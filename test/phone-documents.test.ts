// The phone apps offer documents to an agent without a computer only on a server that says it reads them, and only the
// kinds it reads. The apps' own tests have the rest (AgentFiles.test.ts, AgentFilesTests.swift).
import { readFileSync } from "node:fs";
import path from "node:path";

import { Pool } from "pg";
import { expect, test } from "vitest";

import { AgentReplies } from "../src/core/postgres/agent-replies";
import { postgresSnapshot } from "../src/server/postgres-chat";
import { AGENT_FILES, DOCUMENT_ENDS } from "../src/shared/agent-files";
import { SHAPES } from "../src/shared/rpc-shapes";

const opening = {
  agents: [],
  boardReplies: [],
  conversations: [],
  former: [],
  managesAgents: false,
  messages: [],
  pendingDms: [],
  people: [],
  you: "me",
};
const code = (file: string): string =>
  readFileSync(path.join(import.meta.dirname, "../mobile", file), "utf-8");

const says = (readsDocuments?: boolean) =>
  postgresSnapshot(opening, {
    installation: "Pomar",
    methods: [],
    name: "Ana",
    prefs: {},
    ...(readsDocuments === undefined ? {} : { readsDocuments }),
  }).postgres;
const extract = async (): Promise<string> => await Promise.resolve("");

test("tells the phones that it reads documents only when it does", () => {
  expect(says(true)).toMatchObject({ readsDocuments: true });
  expect(says(false)).not.toHaveProperty("readsDocuments");
  expect(says()).not.toHaveProperty("readsDocuments");
});

test("reads them only with a reader", async () => {
  const pool = new Pool();
  expect(new AgentReplies(pool, { extract }).readsDocuments).toBeTruthy();
  expect(new AgentReplies(pool, {}).readsDocuments).toBeFalsy();
  await pool.end();
});

test.each([
  [
    "android/src/core/AgentFiles.ts",
    /DOCUMENT_ENDS[^=]*= \[(?<ends>[^\]]+)\]/u,
  ],
  [
    "ios/Core/Sources/TucanoCore/AgentFiles.swift",
    /documentEnds: Set<String> = \[(?<ends>[^\]]+)\]/u,
  ],
])("keeps the kinds of %s the same as the server's", (file, list) => {
  const ends = list.exec(code(file))?.groups?.ends ?? "";
  expect(
    [...ends.matchAll(/["'](?<end>\w+)["']/gu)].map((m) => m.groups?.end)
  ).toStrictEqual(DOCUMENT_ENDS);
});

// The server takes a field it doesn't know without a word, and then goes by what it finds out itself.
test.each([
  ["android/src/core/AgentFiles.ts", /(?<field>\w+): \[\.\.\.\(leave\.there/u],
  [
    "ios/Core/Sources/TucanoCore/PendingSend.swift",
    /p\["(?<field>\w+)"\] = \.array\(\(leave\.there/u,
  ],
])("says who has a computer in %s by the server's own name", (file, sent) => {
  const field = sent.exec(code(file))?.groups?.field ?? "";
  expect(field).toBe("filesOnComputer");
  expect(SHAPES.sendMessage).toHaveProperty(field);
});

test("keeps the limits of both the same as the server's", () => {
  const mb = 1024 * 1024;
  const { bytes, count, total } = AGENT_FILES;
  expect(code("android/src/core/AgentFiles.ts")).toContain(
    `FILE_LIMITS = { count: ${count}, sizeMB: ${bytes / mb}, totalMB: ${total / mb} }`
  );
  expect(code("ios/Core/Sources/TucanoCore/AgentFiles.swift")).toContain(
    `static let count = ${count}, sizeMB = ${bytes / mb}, totalMB = ${total / mb}`
  );
});
