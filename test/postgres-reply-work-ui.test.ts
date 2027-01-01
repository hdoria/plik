// Only the AI provider is local. The built server, queue, SSE and both
// browser sessions use a disposable PostgreSQL installation.
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { hashSecret } from "../src/core/people-rules";
import type { AgentReplyView } from "../src/shared/agents";
import { builtServer, builtServerReady } from "./helpers/built-server";
import type { BuiltServer } from "./helpers/built-server";
import { firstNavigation } from "./helpers/first-navigation";
import { withoutFirstSetup } from "./helpers/first-setup";
import { pageErrors } from "./helpers/page-errors";
import { phoneApp } from "./helpers/phone-app";
import type { PhoneStore } from "./helpers/phone-app";
import { openPage, waitFor } from "./helpers/postgres-page";
import type { Page as Line } from "./helpers/postgres-page";

const settings = {
  NODE_OPTIONS: [
    process.env.NODE_OPTIONS,
    ...["reply-work-provider.ts", "openai-in-parts.ts"].map(
      (name) =>
        `--import=${pathToFileURL(path.join(import.meta.dirname, "helpers", name)).href}`
    ),
  ].join(" "),
  TUCANO_OPENAI_API_KEY: "fixture-only-not-a-key",
};
const ready =
  builtServerReady &&
  (process.env.GITHUB_ACTIONS === "true" ||
    existsSync(chromium.executablePath()));

describe.skipIf(!ready)("following a request on PostgreSQL", () => {
  let server: BuiltServer;
  let browser: Browser;
  let owner: Line;
  let member: Line;
  let tab: Page;
  let channel: string;
  let liaId: string;
  let errors: () => string[];
  let ownerKey: string;
  let memberKey: string;
  let phone: PhoneStore;
  const openPhone = async (key = memberKey, conversationId = channel) => {
    const app = await phoneApp();
    phone = new app.Store(
      { id: randomUUID(), origin: server.url, pin: null },
      key
    );
    phone.start();
    await waitFor("the phone opens", () => phone.phase === "live");
    phone.opened(conversationId);
  };
  const line = async (key: string) =>
    await openPage(server.url, { cookie: `tucano=${key}` });
  const keyFor = async (id: string) => {
    const key = `p_${randomBytes(32).toString("base64url")}`;
    await server.admin.query(
      "INSERT INTO person_keys (hash, person_id, created_at) VALUES ($1, $2, $3)",
      [hashSecret(key), id, Date.now()]
    );
    return key;
  };
  const replies = async () =>
    await member.call<AgentReplyView[]>("agentReplies", {
      conversationId: channel,
    });
  const send = async (text: string) => {
    await member.call("sendMessage", { conversationId: channel, text });
  };

  beforeAll(async () => {
    server = await builtServer("Work");
    server.command("owner", "Ana Prado");
    await server.start(settings);
    await withoutFirstSetup(server.admin);
    const { rows } = await server.admin.query<{ id: string }>(
      "SELECT id FROM people WHERE role = 'owner'"
    );
    await server.admin.query(
      `INSERT INTO people (id, name, role, prefs, created_at) VALUES ('person-bia', 'Bia', 'member', '{"seenVersion":"99.0.0"}', 1)`
    );
    const id = rows[0]?.id ?? "";
    ownerKey = await keyFor(id);
    memberKey = await keyFor("person-bia");
    owner = await line(ownerKey);
    member = await line(memberKey);
    const lia = await owner.call<{ id: string }>("createAgent", {
      name: "Lia",
      handle: "lia",
    });
    liaId = lia.id;
    const tom = await owner.call<{ id: string }>("createAgent", {
      name: "Tom",
      handle: "tom",
    });
    channel = await owner.call<string>("createChannel", {
      name: "projeto",
      people: [id, "person-bia"],
      agentIds: [lia.id, tom.id],
    });
    browser = await chromium.launch();
    const context = await browser.newContext({
      locale: "pt-BR",
      serviceWorkers: "block",
      viewport: { height: 850, width: 1280 },
    });
    await context.addCookies([
      { httpOnly: true, name: "tucano", url: server.url, value: memberKey },
    ]);
    tab = await context.newPage();
    errors = pageErrors(tab);
    tab.setDefaultTimeout(15_000);
    await firstNavigation(tab, `${server.url}/#/c/${channel}`);
    await tab.locator(".composer__field textarea").waitFor();
    await openPhone();
  }, 180_000);

  afterAll(async () => {
    phone?.stop();
    member?.close();
    owner?.close();
    await browser?.close();
    await server?.clean();
  }, 120_000);

  it("shows one card, stops one participant, recovers without replay and withdraws the open panel", async () => {
    const card = tab.locator(".reply-work");
    const panel = card.locator(".reply-work__panel");
    await send("@lia Bom dia");
    await waitFor("short answer", async () => {
      const [first] = await replies();
      return first?.status === "done";
    });
    await expect(card.count()).resolves.toBe(0);
    await send("@lia @tom Revisem devagar os prazos da campanha");
    await waitFor("both agents", async () => {
      const list = await replies();
      return list.filter((r) => r.status === "running").length === 2;
    });
    await waitFor(
      "both dispatches",
      () => server.log().split("[test] work provider called").length === 4
    );
    await card.waitFor();
    await expect(card.locator(".reply-work__person").count()).resolves.toBe(2);
    await expect(
      owner.call("agentReplies", { conversationId: channel })
    ).resolves.toStrictEqual([]);
    const live = await replies();
    const request = live.find((r) => r.status === "running")?.requestId ?? "";
    const onPhone = () => phone.replyWork(channel, request);
    await waitFor("both on Android", () => onPhone().length === 2);
    expect(onPhone().map((r) => r.work.showAt)).toStrictEqual(
      live.filter((r) => r.requestId === request).map((r) => r.work?.showAt)
    );
    await tab.reload();
    await card.waitFor();
    await card.locator(":scope > button[aria-expanded]").click();
    await panel.waitFor();
    const shots = process.env.WORK_SHOTS;
    if (shots !== undefined) {
      await tab.screenshot({ path: path.join(shots, "live.png") });
      writeFileSync(
        path.join(shots, "live.json"),
        JSON.stringify(await replies())
      );
    }
    await card.locator(".reply-work__person button").first().click();
    await waitFor("stop", async () => {
      const list = await replies();
      return list.some((r) => r.status === "cancelled");
    });
    await expect
      .poll(
        async () => await card.locator(".reply-work__person button").count()
      )
      .toBe(1);
    await waitFor("stop reaches Android", () =>
      onPhone().some((r) => r.status === "cancelled")
    );
    phone.stop();
    member.close();
    owner.close();
    await server.stop();
    await server.start(settings);
    member = await line(memberKey);
    owner = await line(ownerKey);
    await tab.reload();
    await card.waitFor();
    await expect(card.count()).resolves.toBe(1);
    await openPhone();
    await waitFor("history on Android", () => onPhone().length === 2);
    expect(
      onPhone()
        .map((r) => r.status)
        .toSorted()
    ).toStrictEqual(["cancelled", "failed"]);
    const ended = await replies();
    expect(ended.map((r) => r.status).toSorted()).toStrictEqual([
      "cancelled",
      "done",
      "failed",
    ]);
    expect(ended.find((r) => r.status === "failed")?.reason).toBe(
      "interrupted"
    );
    if (shots !== undefined) {
      writeFileSync(path.join(shots, "ended.json"), JSON.stringify(ended));
    }
    await card.locator(":scope > button[aria-expanded]").click();
    await panel.waitFor();
    await owner.call("setChannelPeople", { id: channel, people: [] });
    await card.waitFor({ state: "detached" });
    await waitFor(
      "Android forgets the conversation",
      () => phone.conversation(channel) === null && onPhone().length === 0
    );
    await expect(replies()).rejects.toThrow(/.+/u);
    expect(server.log().split("[test] work provider called")).toHaveLength(4);
    expect(errors()).toStrictEqual([]);
  }, 120_000);

  it("shows the finished card once inside an archived thread, and the steps of a routine that was stopped", async () => {
    const id = await owner.call<string>("createChannel", {
      agentIds: [liaId],
      name: "resumo",
    });
    const mine = async () =>
      await owner.call<AgentReplyView[]>("agentReplies", {
        conversationId: id,
      });
    const age = async (status: string) => {
      await waitFor(status, async () => {
        const [latest] = await mine();
        return latest?.status === status;
      });
      const [latest] = await mine();
      await server.admin.query(
        "UPDATE agent_replies SET created_at = created_at - 121000 WHERE id = $1",
        [latest?.id]
      );
      return latest?.requestId ?? "";
    };
    const context = await browser.newContext({
      locale: "pt-BR",
      serviceWorkers: "block",
    });
    await context.addCookies([
      { httpOnly: true, name: "tucano", url: server.url, value: ownerKey },
    ]);
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    const problems = pageErrors(page);
    const card = page.locator(".reply-work");
    await owner.call("sendMessage", {
      conversationId: id,
      text: "@lia Bom dia",
    });
    const rootId = await age("done");
    await firstNavigation(page, `${server.url}/#/c/${id}`);
    await card.waitFor();
    await owner.call("archiveThread", { rootId, archived: true });
    await page.locator(".thread-shelved__open").click();
    await page.locator(".thread__lead").waitFor();
    await expect(
      page.locator(".thread__lead .reply-work").count()
    ).resolves.toBe(1);
    await expect(card.count()).resolves.toBe(1);
    await owner.call("archiveThread", { rootId, archived: false });
    await page.locator(".thread-shelved__open").waitFor({ state: "detached" });
    await expect(card.count()).resolves.toBe(1);
    await page.keyboard.press("Escape");
    await page.locator(".thread__lead").waitFor({ state: "detached" });
    await card.locator(":scope > button[aria-expanded]").click();
    await card.locator(".reply-work__panel").waitFor();
    phone.stop();
    await openPhone(ownerKey, id);
    await waitFor(
      "Android shows the work",
      () => phone.replyWork(id, rootId).length === 1
    );
    await owner.call("deleteMessage", { messageId: rootId });
    await card.waitFor({ state: "detached" });
    await waitFor(
      "Android withdraws the work",
      () => phone.replyWork(id, rootId).length === 0
    );
    const routine = await owner.call<{ id: string }>("saveRoutine", {
      routine: {
        agentId: liaId,
        conversationId: id,
        enabled: true,
        name: "Digest",
        prompt: "Summarize the week",
        schedule: { days: [1], time: "09:00" },
        scope: "channel",
      },
    });
    await owner.call("runRoutine", { id: routine.id });
    const request = await age("running");
    await page.reload();
    await card.locator(".reply-work__person button").click();
    await waitFor("routine stopped", async () => {
      const [latest] = await mine();
      return latest?.status === "cancelled" && latest.work !== undefined;
    });
    await page.reload();
    // Once it is over, a routine's run has its steps in place of that card.
    const steps = page.locator(".routine-steps");
    await steps.locator(":scope > button[aria-expanded=false]").click();
    await steps.locator("li").filter({ hasText: "Parada" }).last().waitFor();
    await expect(steps.count()).resolves.toBe(1);
    await expect(card.count()).resolves.toBe(0);
    await waitFor(
      "the stopped routine reaches Android",
      () => phone.replyWork(id, request)[0]?.status === "cancelled"
    );
    expect(problems()).toStrictEqual([]);
    await context.close();
  }, 120_000);

  it("keeps one row per request and addresses a direction from each client", async () => {
    const id = await owner.call<string>("openDm", { agentId: liaId });
    await owner.call("sendMessage", {
      conversationId: id,
      text: "Cartaz do café",
    });
    await owner.call("sendMessage", {
      conversationId: id,
      text: "Cartaz do gelo",
    });
    const context = await browser.newContext({
      locale: "pt-BR",
      serviceWorkers: "block",
      viewport: { height: 850, width: 1280 },
    });
    try {
      await context.addCookies([
        { httpOnly: true, name: "tucano", url: server.url, value: ownerKey },
      ]);
      const page = await context.newPage();
      page.setDefaultTimeout(15_000);
      await firstNavigation(page, `${server.url}/#/c/${id}`);
      const card = page.locator(".reply-work");
      await card.waitFor();
      await expect(card.count()).resolves.toBe(1);
      const coffee = card
        .locator(":scope > div")
        .filter({ hasText: "Cartaz do café" });
      await expect(card.locator(".reply-work__person").count()).resolves.toBe(
        2
      );
      await coffee.getByRole("button", { name: "Orientar" }).click();
      const form = coffee.locator("form");
      let dropped = false;
      await page.route("**/rpc?*", async (route) => {
        if (
          !dropped &&
          route.request().postData()?.includes('"mode":"steer"') === true
        ) {
          dropped = true;
          await route.abort("connectionreset");
        } else {
          await route.fallback();
        }
      });
      await form.locator("textarea").fill("Capa marrom");
      await form.getByRole("button").click();
      await form
        .getByRole("status")
        .filter({ hasText: "Não deu para confirmar" })
        .waitFor();
      expect(dropped).toBeTruthy();
      await form.getByRole("button").click();
      await form.waitFor({ state: "detached" });
      phone.stop();
      await openPhone(ownerKey, id);
      await waitFor(
        "both requests reach Android",
        () => phone.goingReplies(id, null).length === 2
      );
      const ice = phone
        .goingReplies(id, null)
        .find((reply) => reply.work?.requestText === "Cartaz do gelo");
      if (ice === undefined) {
        throw new Error("Android has no request for the second poster");
      }
      const crew = phone.replyWork(id, ice.requestId, ice.work?.batch);
      expect(
        crew
          .map((reply) => reply.work.requestText)
          .toSorted((a, b) => (a ?? "").localeCompare(b ?? ""))
      ).toStrictEqual(["Cartaz do café", "Cartaz do gelo"]);
      await expect(phone.directReply(ice, "Capa azul")).resolves.toBeTruthy();
      const { rows } = await server.admin.query<{
        direction: string;
        request: string;
      }>(
        `SELECT d.text AS direction, m.text AS request FROM messages d
           JOIN agent_replies a ON a.id = d.steer_reply_id JOIN messages m ON m.id = a.request_id
           WHERE d.conversation_id = $1 ORDER BY d.seq`,
        [id]
      );
      expect(rows).toStrictEqual([
        { direction: "Capa marrom", request: "Cartaz do café" },
        { direction: "Capa azul", request: "Cartaz do gelo" },
      ]);
      await card.locator(":scope > button[aria-expanded]").click();
      const details = card.locator(".reply-work__panel");
      await details.getByText("Cartaz do café", { exact: true }).waitFor();
      await details.getByText("Cartaz do gelo", { exact: true }).waitFor();
      const shots = process.env.WORK_SHOTS;
      if (shots !== undefined) {
        await page.screenshot({ path: path.join(shots, "parallel.png") });
      }
    } finally {
      await context.close();
    }
  }, 90_000);
});
