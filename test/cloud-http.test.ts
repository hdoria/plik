// Production headers and browser vs native transport, without a live account.
import { createServer } from "node:http";

import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";

import { hashSecret } from "../src/core/people-rules";
import { loadServerBrand } from "../src/server/brand";
import { cloudConfig, objectOf } from "../src/server/cloud-config";
import { cloudDirectory } from "../src/server/cloud-directory";
import { CloudEntry } from "../src/server/cloud-entry";
import { cloudHttp } from "../src/server/cloud-http";

const origin = "https://plik.chat";
const email = "team@example.org";
const app = "application/json";
const form = "application/x-www-form-urlencoded";
const first = { name: "West", id: "west", secret: "a".repeat(43) };
const second = { name: "East", id: "east", secret: "b".repeat(43) };
const config = cloudConfig({ origin, spaces: [first, second] });
const brand = loadServerBrand({ pageDir: import.meta.dirname });
const stamp = "s".repeat(43);
const ticket = "t".repeat(43);
let door: CloudEntry;
let address: string;
let delivered: string[];
let offline = false;
const server = createServer((req, res) => {
  req.headers.host =
    req.headers["x-test-host"] === "other" ? "other.example" : "plik.chat";
  void cloudHttp({ origin, brand, door, address: () => "192.0.2.5" }, req, res);
});

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const at = server.address();
  if (at === null || typeof at === "string") {
    throw new Error("No portal port");
  }
  address = `http://127.0.0.1:${at.port}`;
});

beforeEach(() => {
  offline = false;
  delivered = [];
  door = new CloudEntry(config, {
    send: async (mail) => {
      delivered.push(mail.text);
      await Promise.resolve();
    },
    directory: {
      lookup: async (_, value) =>
        await Promise.resolve(
          value === email ? { stamp, role: "member" as const } : undefined
        ),
      async issue() {
        if (offline) {
          throw new Error("private error");
        }
        return await Promise.resolve(ticket);
      },
    },
  });
});

afterAll(async () => {
  await server[Symbol.asyncDispose]();
});

async function post(
  data: Record<string, string>,
  type = app,
  headers: Record<string, string> = {}
) {
  return await fetch(`${address}/sign-in`, {
    headers: { "content-type": type, ...headers },
    method: "POST",
    body: type === form ? new URLSearchParams(data) : JSON.stringify(data),
    signal: AbortSignal.timeout(4000),
    redirect: "manual",
  });
}

async function answers(response: Response) {
  const value: unknown = await response.json();
  return objectOf(value);
}

async function choice() {
  const start = await post({ do: "email", email });
  const asked = await answers(start);
  expect(asked).not.toHaveProperty("spaces");
  expect(start.headers.get("set-cookie")).toBeNull();
  await door.settle();
  const code = /\d{6}/u.exec(delivered[0] ?? "")?.[0];
  if (code === undefined || typeof asked.flow !== "string") {
    throw new Error("No challenge");
  }
  const response = await post({ do: "code", flow: asked.flow, code });
  const result = await answers(response);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(result.spaces).toHaveLength(2);
  expect(JSON.stringify(result)).not.toContain(stamp);
  expect(JSON.stringify(result)).not.toContain(first.secret);
  if (typeof result.selection !== "string") {
    throw new TypeError("No choice");
  }
  return result.selection;
}

test("announces a directory, never sets a browser cookie in native mode and spends exactly one selection per space", async () => {
  const start = await fetch(`${address}/sign-in`, {
    signal: AbortSignal.timeout(4000),
  });
  await expect(answers(start)).resolves.toMatchObject({
    server: "popos",
    email: true,
    cloud: true,
  });
  const selection = await choice();
  const one = { do: "space", id: first.id, selection };
  const opened = await post(one);
  await expect(answers(opened)).resolves.toStrictEqual({ ticket });
  expect(opened.headers.get("set-cookie")).toBeNull();
  await expect(post(one)).resolves.toHaveProperty("status", 410);
  await expect(post({ ...one, id: "other" })).resolves.toHaveProperty(
    "status",
    410
  );
  await expect(post({ ...one, id: second.id })).resolves.toHaveProperty(
    "status",
    200
  );
});

test("requires a matching Origin for forms and none for app requests", async () => {
  const input = { do: "email", email };
  await expect(post(input, form)).resolves.toHaveProperty("status", 403);
  await expect(
    post(input, form, { origin: "https://west.plik.chat" })
  ).resolves.toHaveProperty("status", 403);
  await expect(post(input, app, { origin })).resolves.toHaveProperty(
    "status",
    403
  );
  await expect(
    post(input, form, { origin, "x-test-host": "other" })
  ).resolves.toHaveProperty("status", 404);
  await expect(post(input, "text/plain")).resolves.toHaveProperty(
    "status",
    415
  );
  await expect(post({ do: "email", email: "wrong" })).resolves.toHaveProperty(
    "status",
    400
  );
  await expect(
    post({ do: "email", email: "z".repeat(9000) })
  ).resolves.toHaveProperty("status", 413);
  expect(delivered).toHaveLength(0);
});

test("keeps the browser's request on the public host and refuses a stale tab", async () => {
  const a = await post({ do: "email", email }, form, {
    origin,
    "x-forwarded-proto": "http",
  });
  const header = a.headers.get("set-cookie") ?? "";
  expect(header).toMatch(
    /__Host-popos-cloud-step=[\w-]{43}; HttpOnly; SameSite=Strict; Path=\/; Max-Age=600; Secure/u
  );
  const page = await a.text();
  expect(page).not.toContain("West");
  expect(page).not.toContain("East");
  await door.settle();
  const code = /\d{6}/u.exec(delivered[0] ?? "")?.[0] ?? "";
  const b = await post({ do: "code", code }, form, {
    origin,
    cookie: header.split(";")[0] ?? "",
  });
  const selected = await b.text();
  expect(selected).toContain("west.plik.chat");
  const selection = /__Host-popos-cloud-spaces=(?<choice>[\w-]{43})/u.exec(
    b.headers.get("set-cookie") ?? ""
  )?.groups?.choice;
  if (selection === undefined) {
    throw new Error("No choice cookie");
  }
  const cookie = `__Host-popos-cloud-spaces=${selection}`;
  expect(selected).not.toContain(selection);
  const input = { do: "space", id: first.id, choice: "old" };
  await expect(post(input, form, { origin, cookie })).resolves.toHaveProperty(
    "status",
    410
  );
  const entry = await post({ ...input, choice: hashSecret(selection) }, form, {
    origin,
    cookie,
  });
  expect(entry.headers.get("referrer-policy")).toBe("origin");
  expect(entry.headers.get("content-security-policy")).toContain(
    "form-action https://west.plik.chat"
  );
  expect(entry.headers.get("location")).toBeNull();
  await expect(entry.text()).resolves.toContain(
    'action="https://west.plik.chat/cloud/enter"'
  );
  await post({ do: "change" }, form, { origin, cookie });
  expect(door.list(selection)).toBeUndefined();
});

test("keeps a healthy option when a ticket request fails without relaying the reason", async () => {
  const selection = await choice();
  offline = true;
  const failed = await post({ do: "space", id: first.id, selection });
  expect(failed.status).toBe(503);
  await expect(answers(failed)).resolves.toStrictEqual({
    error: "unavailable",
  });
  offline = false;
  await expect(
    post({ do: "space", id: second.id, selection })
  ).resolves.toHaveProperty("status", 200);
});

test.each(["null", "not JSON", '{"member":{}}', "x".repeat(2049)])(
  "rejects incomplete or oversized directory answers",
  async (body) => {
    const d = cloudDirectory(
      async () => await Promise.resolve(new Response(body))
    );
    const [space] = config.spaces;
    if (!space) {
      throw new Error("No space");
    }
    await expect(d.lookup(space, email)).rejects.toThrow(/.+/u);
  }
);
