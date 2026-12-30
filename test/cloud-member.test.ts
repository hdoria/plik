// The installation's two Cloud requests. PostgreSQL and the binding between
// the two are exercised separately in postgres-cloud-member.test.ts.
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";

import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { newKey } from "../src/core/people-rules";
import { CloudMembers } from "../src/core/postgres/cloud-member";
import { makeCloudMember } from "../src/server/cloud-member";
import { inLang, L } from "../src/shared/lang";

const token = () => randomBytes(32).toString("base64url");
const cloud = "https://cloud.example.com";
const origin = "https://office.example.com";
const secret = token();
const lookup = token();
const stamp = token();
const ticket = token();
const key = newKey();
const auth = { authorization: `Bearer ${secret}` };
const app = { name: "Laptop", platform: "MacOS", ticket };
const MEMBER = "/cloud/member";
const ENTER = "/cloud/enter";
const FORM = "application/x-www-form-urlencoded";
const pool = new Pool();
const member = vi.spyOn(CloudMembers.prototype, "member");
const issue = vi.spyOn(CloudMembers.prototype, "issue");
const enter = vi.spyOn(CloudMembers.prototype, "enter");
const door = makeCloudMember(pool, { cloud, origin, secret });
const server = createServer((req, res) => {
  void door.handle(req, res, req.url ?? "");
});
let address = "";

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const at = server.address();
  if (at === null || typeof at === "string") {
    throw new Error("Cloud test server has no port");
  }
  address = `http://127.0.0.1:${at.port}`;
});

beforeEach(() => {
  member.mockReset().mockResolvedValue({ role: "admin", stamp });
  issue.mockReset().mockResolvedValue({ ticket });
  enter.mockReset().mockResolvedValue({ key });
});

afterAll(async () => {
  vi.restoreAllMocks();
  await server[Symbol.asyncDispose]();
  await pool.end();
});

const ask = async (
  path: string,
  body: unknown,
  headers: Record<string, string> = {}
) =>
  await fetch(address + path, {
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "content-type": "application/json", ...headers },
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(5000),
  });

test("tells the directory only the role and stamp, absence, or a one-use ticket", async () => {
  const found = await ask(MEMBER, { lookup }, auth);
  expect(found.status).toBe(200);
  expect(found.headers.get("cache-control")).toContain("no-store");
  expect(found.headers.get("set-cookie")).toBeNull();
  await expect(found.json()).resolves.toStrictEqual({
    member: { role: "admin", stamp },
  });
  expect(member).toHaveBeenCalledWith(lookup);
  member.mockResolvedValueOnce(null);
  const absent = await ask(MEMBER, { lookup }, auth);
  expect(absent.status).toBe(200);
  await expect(absent.json()).resolves.toStrictEqual({ member: null });
  const fresh = await ask(MEMBER, { lookup, stamp }, auth);
  expect(fresh.headers.get("set-cookie")).toBeNull();
  await expect(fresh.json()).resolves.toStrictEqual({ ticket });
  expect(issue).toHaveBeenCalledWith(lookup, stamp);
  expect(enter).not.toHaveBeenCalled();
});

test("requires POST and the directory secret without a browser Origin", async () => {
  const get = await fetch(address + MEMBER, {
    headers: auth,
    signal: AbortSignal.timeout(5000),
  });
  expect(get.status).toBe(405);
  const answers = await Promise.all([
    ask(MEMBER, { lookup }),
    ask(MEMBER, { lookup }, { authorization: secret }),
    ask(MEMBER, { lookup }, { authorization: `Bearer ${token()}` }),
  ]);
  expect(answers.map(({ status }) => status)).toStrictEqual([401, 401, 401]);
  const browser = await ask(MEMBER, { lookup }, { ...auth, origin: cloud });
  expect(browser.status).toBe(403);
  const form = await ask(MEMBER, `lookup=${lookup}`, {
    ...auth,
    "content-type": FORM,
  });
  expect(form.status).toBe(415);
  expect(member).not.toHaveBeenCalled();
  expect(issue).not.toHaveBeenCalled();
});

test("returns one key to an app and no cookie", async () => {
  const answer = await ask(ENTER, app);
  expect(answer.status).toBe(200);
  expect(answer.headers.get("set-cookie")).toBeNull();
  expect(answer.headers.get("cache-control")).toContain("no-store");
  await expect(answer.json()).resolves.toStrictEqual({ key });
  expect(enter).toHaveBeenCalledWith(ticket, "Laptop · macos");
});

test("only the portal's form gets a cookie and a clean redirect", async () => {
  const answer = await ask(ENTER, `ticket=${ticket}`, {
    "content-type": `${FORM}; charset=UTF-8`,
    origin: cloud,
    "user-agent": "Firefox/143.0",
  });
  expect(answer.status).toBe(303);
  expect(answer.headers.get("location")).toBe("/");
  expect(answer.headers.get("set-cookie")).toBe(
    `tucano=${key}; HttpOnly; SameSite=Lax; Path=/; Max-Age=31536000; Secure`
  );
  expect(answer.headers.get("cache-control")).toContain("no-store");
  await expect(answer.text()).resolves.toBe("");
  expect(enter).toHaveBeenCalledWith(ticket, "Firefox · browser");
});

test.each([undefined, "null", origin, `${cloud}/`, `${cloud}.example.net`])(
  "refuses a browser form from %s before spending the ticket",
  async (from) => {
    const answer = await ask(ENTER, `ticket=${ticket}`, {
      "content-type": FORM,
      ...(from === undefined ? {} : { origin: from }),
    });
    expect(answer.status).toBe(403);
    expect(enter).not.toHaveBeenCalled();
  }
);

test.each([cloud, origin, "null"])(
  "never gives the key to a JSON call from %s",
  async (from) => {
    const answer = await ask(ENTER, app, { origin: from });
    expect(answer.status).toBe(403);
    expect(enter).not.toHaveBeenCalled();
  }
);

test("refuses malformed or oversized requests before touching the store", async () => {
  const bad = await Promise.all([
    ask(MEMBER, "{", auth),
    ask(MEMBER, null, auth),
    ask(MEMBER, { lookup: `!${lookup.slice(1)}` }, auth),
    ask(MEMBER, { lookup, stamp: 1 }, auth),
    ask(MEMBER, { lookup, stamp: stamp.slice(1) }, auth),
    ask(MEMBER, { email: "private@example.com", lookup }, auth),
    ask(ENTER, { ...app, name: 17 }),
    ask(ENTER, { ...app, ticket: ticket.slice(1) }),
    ask(ENTER, `ticket=${ticket}&ticket=${ticket}`, {
      "content-type": FORM,
      origin: cloud,
    }),
  ]);
  expect(bad.map(({ status }) => status)).toStrictEqual(bad.map(() => 400));
  const large = await ask(ENTER, { ...app, name: "x".repeat(5000) });
  expect(large.status).toBe(413);
  const text = await ask(ENTER, app, { "content-type": "text/plain" });
  expect(text.status).toBe(415);
  expect(member).not.toHaveBeenCalled();
  expect(issue).not.toHaveBeenCalled();
  expect(enter).not.toHaveBeenCalled();
});

test("a stale stamp or spent ticket is gone, and a failed store leaks nothing", async () => {
  issue.mockResolvedValueOnce(undefined);
  enter.mockResolvedValueOnce(undefined);
  const stale = await ask(MEMBER, { lookup, stamp }, auth);
  const spent = await ask(ENTER, app);
  expect(stale.status).toBe(410);
  expect(spent.status).toBe(410);
  const error = new Error("unavailable database with private details");
  member.mockRejectedValueOnce(error);
  enter.mockRejectedValueOnce(error);
  const missing = await ask(MEMBER, { lookup }, auth);
  const failed = await ask(ENTER, app);
  expect(missing.status).toBe(503);
  expect(failed.status).toBe(503);
  expect(failed.headers.get("set-cookie")).toBeNull();
  await expect(failed.text()).resolves.toBe("");
  await expect(missing.text()).resolves.toBe("");
});

test.each([410, 503])(
  "sends the browser back to the portal with a safe page on %i",
  async (status) => {
    if (status === 503) {
      enter.mockRejectedValueOnce(new Error("private database error"));
    } else {
      enter.mockResolvedValueOnce(undefined);
    }
    const answer = await ask(ENTER, `ticket=${ticket}`, {
      "accept-language": "pt-BR,en;q=0.9",
      "content-type": FORM,
      origin: cloud,
    });
    expect(answer.status).toBe(status);
    expect(answer.headers.get("content-type")).toContain("text/html");
    expect(answer.headers.get("cache-control")).toContain("no-store");
    expect(answer.headers.get("content-security-policy")).toContain(
      "frame-ancestors 'none'"
    );
    expect(answer.headers.get("set-cookie")).toBeNull();
    const page = await answer.text();
    expect(page).toContain(`href="${cloud}/?login=1"`);
    expect(page).toContain(
      inLang("pt", () =>
        status === 410
          ? L("main.door.expiredSpace")
          : L("main.door.spaceUnavailable")
      )
    );
    expect(page).not.toContain("private database error");
    expect(page).not.toContain(ticket);
  }
);
