// The built PostgreSQL server, Chromium and the local provider fixture.
// Check the original and the drawing independently of what the page claims.
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";

import type { Pool } from "pg";
import type { Locator, Page, Route } from "playwright";
import { expect } from "vitest";

import { isRecord } from "../../src/core/ai/service";
import { firstNavigation } from "./first-navigation";

// Omit just the selected stream response or access events. All other events,
// including the marked attachment and provider reply, still reach the page.
export async function allowStreamLoss(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const Stream = window.EventSource;
    window.EventSource = class extends Stream {
      constructor(address: string | URL) {
        super(address);
        this.addEventListener("message", (e: MessageEvent<string>) => {
          const wire: unknown = JSON.parse(e.data);
          if (typeof wire !== "object" || !wire) {
            return;
          }
          const flags = document.documentElement.dataset;
          if (
            "id" in wire &&
            typeof wire.id === "number" &&
            String(wire.id) === flags.loseAnswer
          ) {
            e.stopImmediatePropagation();
            const { id } = wire;
            delete flags.loseAnswer;
            window.addEventListener(
              "lost-answer",
              () => {
                this.dispatchEvent(
                  new MessageEvent("message", {
                    data: JSON.stringify({ id, transport: 0 }),
                  })
                );
              },
              { once: true }
            );
            flags.answerLost = "true";
          }
          if (
            "event" in wire &&
            typeof wire.event === "object" &&
            wire.event &&
            "type" in wire.event
          ) {
            if (
              flags.dropPauses !== undefined &&
              wire.event.type === "agents_paused"
            ) {
              e.stopImmediatePropagation();
              flags.dropPauses = String(Number(flags.dropPauses) + 1);
            }
            if (
              flags.dropComputers !== undefined &&
              wire.event.type === "agent_computers"
            ) {
              e.stopImmediatePropagation();
              flags.dropComputers = String(Number(flags.dropComputers) + 1);
            }
          }
        });
      }
    };
  });
}

function loseWriteAnswers(page: Page, reads: string[], writes: string[]) {
  return async (route: Route): Promise<void> => {
    const body: unknown = route.request().postDataJSON();
    if (
      isRecord(body) &&
      isRecord(body.params) &&
      typeof body.params.clientId === "string"
    ) {
      if (body.method === "sendMessage" && typeof body.id === "number") {
        writes.push(body.params.clientId);
        await page.evaluate((id) => {
          document.documentElement.dataset.loseAnswer = String(id);
        }, body.id);
      } else if (body.method === "fileChange") {
        reads.push(body.params.clientId);
      }
    }
    await route.fallback();
  };
}

async function loseImageAnswer(page: Page, submit: Locator): Promise<void> {
  const reads: string[] = [];
  const writes: string[] = [];
  const track = loseWriteAnswers(page, reads, writes);
  await page.route("**/rpc?*", track);
  try {
    await submit.press("Enter");
    await page.locator('html[data-answer-lost="true"]').waitFor();
    await page.getByText(/^Imagens conferidas /u).waitFor();
    await page.locator('.work-panel__body[aria-busy="false"]').waitFor();
    await page.evaluate(() => window.dispatchEvent(new Event("lost-answer")));
    await page
      .locator(".side-panel--work")
      .getByText(/Enviado pra Lia|Não deu pra confirmar/u)
      .waitFor();
    expect(reads).toHaveLength(2);
    expect(reads[1]).toBe(reads[0]);
    expect(writes).toStrictEqual([reads[0]]);
  } finally {
    await page.unroute("**/rpc?*", track);
  }
}

// Keep the original and its notes open while the agent answers in another tab.
export async function nextVersion(page: Page): Promise<void> {
  const panel = page.locator(".side-panel--work");
  await page.locator(".artifact-image__show").first().press("Enter");
  await page
    .locator(".lightbox")
    .getByRole("button", { name: "Pedir uma mudança" })
    .press("Enter");
  await panel.locator(".picture__image:enabled").press("Enter");
  await panel.locator("textarea").fill("Manter a primeira versão");
  await panel.locator("textarea").press("Enter");
  const note = panel.getByRole("button", {
    name: "1. Manter a primeira versão",
  });
  await note.waitFor();
  const compare = panel.getByRole("button", { name: "Comparar" });
  await expect(compare.count()).resolves.toBe(0);
  const allow = panel.getByRole("checkbox");
  await allow.check();
  let missed = 0;
  const missRefresh = async (route: Route): Promise<void> => {
    const body: unknown = route.request().postDataJSON();
    if (
      isRecord(body) &&
      body.method === "fileChange" &&
      isRecord(body.params) &&
      body.params.open === true
    ) {
      missed += 1;
      await route.abort();
    } else {
      await route.fallback();
    }
  };
  const other = await page.context().newPage();
  await page.route("**/rpc?*", missRefresh);
  try {
    await firstNavigation(other, page.url());
    await other.locator(".sidebar").getByText("Lia").first().click();
    const field = other.locator(".composer__field textarea").first();
    await field.fill("Some as vendas por cidade de novo");
    await field.press("Enter");
    await expect.poll(() => missed, { timeout: 35_000 }).toBe(4);
    const retry = panel.getByRole("button", { name: "Tentar de novo" });
    await retry.waitFor();
    await note.waitFor();
    await expect(allow.isChecked()).resolves.toBe(false);
    await expect(allow.isDisabled()).resolves.toBe(true);
    const submit = panel.getByRole("button", { name: "Enviar", exact: true });
    await expect(submit.isDisabled()).resolves.toBe(true);
    await page.unroute("**/rpc?*", missRefresh);
    await retry.press("Enter");
    await compare.waitFor();
    await note.waitFor();
    await expect(allow.isChecked()).resolves.toBe(false);
    await expect(allow.isEnabled()).resolves.toBe(true);
    await expect(submit.isDisabled()).resolves.toBe(true);
    await panel.getByRole("button", { name: "Fechar" }).click();
  } finally {
    await page.unroute("**/rpc?*", missRefresh);
    await other.close();
  }
}

async function editRole(page: Page): Promise<void> {
  const other = await page.context().newPage();
  try {
    await firstNavigation(other, new URL(page.url()).origin);
    const agent = other.locator(".agent-row", { hasText: "Lia" });
    await agent.hover();
    await agent.locator(".agent-row__gear").click();
    await other.getByRole("tab", { name: "Perfil" }).click();
    await other.getByLabel("Papel", { exact: true }).fill("Revisa relatórios");
    const bar = other.locator(".agent-page__save");
    await bar.getByRole("button", { name: "Salvar", exact: true }).click();
    await bar.waitFor({ state: "detached" });
  } finally {
    await other.close();
  }
}

// An unrelated runner registration refreshes computer availability for all
// tabs, even though the selected agent still has no connected computer.
async function registerElsewhere(page: Page): Promise<void> {
  const other = await page.context().newPage();
  try {
    await firstNavigation(other, new URL(page.url()).origin);
    await other.getByRole("button", { name: "Pessoas e papéis" }).click();
    await other.getByRole("button", { name: "Conectar computador" }).click();
    const dialog = other.getByRole("dialog");
    await dialog.getByLabel("Nome aqui").fill("Outro computador");
    await dialog.getByLabel("Nome aqui").press("Enter");
    await dialog.getByRole("button", { name: "Concluir" }).click();
    const row = other.locator("[data-runner]", { hasText: "Outro computador" });
    await row.getByRole("button", { name: "Remover" }).click();
    await dialog.getByRole("button", { name: "Remover" }).click();
    await row.waitFor({ state: "detached" });
  } finally {
    await other.close();
  }
}

// The other tab changes the actual runner grant. The editor does not hear
// those events. The last read and the refused write must both recover.
async function missedComputer(page: Page): Promise<void> {
  const other = await page.context().newPage();
  const panel = page.locator(".side-panel--work");
  const checkbox = panel.getByRole("checkbox");
  const computer = panel.getByText(/original também vai para o computador/u);
  const submit = panel.getByRole("button", { name: "Enviar 2 pedidos" });
  const changeAccess = async (on: boolean) => {
    const access = other.getByRole("switch", { name: "Lia" });
    await access.click();
    await expect
      .poll(async () => await access.getAttribute("aria-checked"))
      .toBe(String(on));
  };
  const revokeDuringWrite = async (route: Route) => {
    const body: unknown = route.request().postDataJSON();
    if (isRecord(body) && body.method === "sendMessage") {
      await changeAccess(false);
    }
    await route.fallback();
  };
  const review = async (on: boolean) => {
    await submit.press("Enter");
    await panel.locator("input[type=checkbox]:enabled:not(:checked)").waitFor();
    await expect(computer.count()).resolves.toBe(Number(on));
    await expect(submit.isDisabled()).resolves.toBe(true);
    await panel.getByText("Renomeie a função").waitFor();
    await panel.getByText("Some as taxas").waitFor();
  };
  try {
    await firstNavigation(other, new URL(page.url()).origin);
    await other.getByRole("button", { name: "Pessoas e papéis" }).click();
    await page.evaluate(() => {
      document.documentElement.dataset.dropComputers = "0";
    });
    await checkbox.check();
    await changeAccess(true);
    await page.locator('html[data-drop-computers="1"]').waitFor();
    await expect(checkbox.isChecked()).resolves.toBe(true);
    await review(true);
    await panel
      .getByRole("status")
      .filter({ hasText: "O acesso ao computador do agente mudou." })
      .waitFor();
    await checkbox.check();
    await changeAccess(false);
    await review(false);
    await checkbox.check();
    await changeAccess(true);
    await review(true);
    await checkbox.check();
    await page.route("**/rpc?*", revokeDuringWrite);
    await review(false);
    await page.locator('html[data-drop-computers="4"]').waitFor();
  } finally {
    await page.unroute("**/rpc?*", revokeDuringWrite);
    await page.evaluate(() => {
      delete document.documentElement.dataset.dropComputers;
    });
    await other.close();
  }
}

const digest = (data: Buffer): string =>
  createHash("sha256").update(data).digest("hex").slice(0, 16);

// Two versions of the same fictional report. The first is the one marked.
export async function salesChart(page: Page, revised = false): Promise<Buffer> {
  const png = await page.evaluate((changed) => {
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 320;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Canvas unavailable");
    }
    ctx.fillStyle = "#f6f9ff";
    ctx.fillRect(0, 0, 640, 320);
    ctx.fillStyle = "#1c2b46";
    ctx.font = "bold 29px sans-serif";
    ctx.fillText("Vendas por cidade", 36, 54);
    ctx.font = "21px sans-serif";
    for (const [i, name] of ["Recife", "Natal", "Salvador"].entries()) {
      const y = 94 + i * 72;
      const total = (changed ? 17 : 12) + i * 6;
      ctx.fillStyle = changed ? "#177c6c" : "#5254bd";
      ctx.fillRect(164, y, total * 13, 34);
      ctx.fillStyle = "#1c2b46";
      ctx.fillText(name, 36, y + 24);
      ctx.fillText(String(total), 180 + total * 13, y + 24);
    }
    return canvas.toDataURL().split(",")[1] ?? "";
  }, revised);
  return Buffer.from(png, "base64");
}

export async function changeInBrowser(
  page: Page,
  db: Pool,
  original: Buffer,
  shots: string
): Promise<void> {
  const count = async (): Promise<number> => {
    const { rows } = await db.query(
      "SELECT id FROM messages WHERE author_kind='person'"
    );
    return rows.length;
  };
  const before = await count();
  const panel = page.locator(".side-panel--work");
  const shot = async (name: string): Promise<void> => {
    if (shots) {
      await panel.screenshot({
        animations: "disabled",
        path: path.join(shots, `change-${name}.png`),
      });
    }
  };
  const note = async (text: string): Promise<void> => {
    const field = panel.locator("textarea");
    await field.fill(text);
    await field.press("Enter");
    await field.waitFor({ state: "detached" });
  };
  const send = async (n: number): Promise<void> => {
    const allow = panel.getByRole("checkbox");
    const submit = panel.getByRole("button", { name: "Enviar 2 pedidos" });
    await expect(allow.isChecked()).resolves.toBe(false);
    await expect(submit.isDisabled()).resolves.toBe(true);
    await allow.press("Space");
    await expect(count()).resolves.toBe(n);
    await (n === before
      ? loseImageAnswer(page, submit)
      : submit.press("Enter"));
    await panel.getByText("Enviado pra Lia").waitFor();
    await expect(count()).resolves.toBe(n + 1);
    await panel.getByRole("button", { name: "Fechar" }).click();
  };

  await page.locator(".artifact-image__show").first().press("Enter");
  await page
    .getByRole("button", { name: "Pedir uma mudança" })
    .and(page.locator(".lightbox button"))
    .press("Enter");
  await panel.getByRole("button", { name: "Comparar" }).click();
  const pair = panel.locator(".picture__pair img");
  await expect
    .poll(
      async () =>
        await pair.evaluateAll(
          (els) =>
            els.filter(
              (el) => el instanceof HTMLImageElement && el.naturalWidth > 0
            ).length
        )
    )
    .toBe(2);
  expect(await pair.first().getAttribute("src")).not.toBe(
    await pair.last().getAttribute("src")
  );
  await shot("compare");
  await panel.getByRole("button", { name: "Versão 1" }).click();
  // A key press, unlike a click, does not wait for a disabled button.
  const point = panel.locator(".picture__image:enabled");
  await point.press("ArrowLeft");
  await point.press("Enter");
  await note("Use verde na barra de Natal");
  await point.click({ position: { x: 18, y: 25 } });
  await note("Aumente o título");
  await panel
    .getByRole("button", { name: "1. Use verde na barra de Natal" })
    .waitFor();
  await expect(count()).resolves.toBe(before);
  await shot("image");
  await send(before);
  const { rows } = await db.query<{
    data: Buffer;
  }>(`SELECT f.data FROM message_attachments f JOIN messages m ON m.id=f.message_id
    WHERE m.author_kind='person' AND f.kind='image'`);
  const copy = rows[0]?.data;
  if (!copy) {
    throw new Error("No drawing");
  }
  expect(copy.equals(original)).toBe(false);
  await page
    .getByText(`Imagens conferidas ${digest(copy)} ${digest(original)}`)
    .waitFor();
  const marked = await page.evaluate(async (data) => {
    const img = new Image();
    img.src = `data:image/png;base64,${data}`;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return false;
    }
    ctx.drawImage(img, 0, 0);
    const pixels = ctx.getImageData(0, 0, img.width, img.height).data;
    const orange = [0, 0];
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] === 255 && pixels[i + 1] === 140 && pixels[i + 2] === 36) {
        const x = (i / 4) % img.width;
        if (x < img.width * 0.25) {
          orange[0] = (orange[0] ?? 0) + 1;
        }
        if (Math.abs(x - img.width * 0.45) < 14) {
          orange[1] = (orange[1] ?? 0) + 1;
        }
      }
    }
    return orange.every((n) => n > 30);
  }, copy.toString("base64"));
  expect(marked).toBe(true);

  const source = page
    .locator(".artifact-card", { hasText: "somar.py.txt" })
    .first();
  await source
    .getByRole("button", { name: "Pedir uma mudança" })
    .press("Enter");
  const lines = panel.locator(".patch__line");
  await lines.first().press("Enter");
  await note("Apagar esta nota");
  const allow = panel.getByRole("checkbox");
  await allow.check();
  await panel.getByText("Apagar esta nota").click();
  await panel.getByRole("button", { name: "Apagar este pedido" }).click();
  await lines.first().press("Enter");
  await note("Renomeie a função");
  await expect(allow.isChecked()).resolves.toBe(false);
  await allow.check();
  await registerElsewhere(page);
  await panel.locator("input[type=checkbox]:enabled:not(:checked)").waitFor();
  await panel.getByText("Renomeie a função").waitFor();
  await allow.check();
  await editRole(page);
  await panel.locator("input[type=checkbox]:enabled:not(:checked)").waitFor();
  await panel.getByText("Renomeie a função").waitFor();
  await allow.check();
  await lines.nth(1).click();
  await note("Some as taxas");
  await shot("code");
  await missedComputer(page);
  await send(before + 1);
  await page.getByText("Código e linhas conferidos").waitFor();
  const requests = await db.query(
    "SELECT chosen_computer, marked_picture FROM agent_replies WHERE chosen_files IS NOT NULL ORDER BY marked_picture"
  );
  expect(requests.rows).toStrictEqual([
    { chosen_computer: false, marked_picture: false },
    { chosen_computer: false, marked_picture: true },
  ]);
}

// Only the older picture exists when the owner prepares to free space.
// A picture delivered after that report stays in the channel.
export async function releaseComparedPicture(
  page: Page,
  db: Pool,
  gap: number
): Promise<void> {
  await db.query(
    "INSERT INTO agents (id, name, handle, instructions, created_at, updated_at) VALUES ('artist', 'Artista', 'artista', '', 1, 1) ON CONFLICT (id) DO NOTHING"
  );
  const attach = async (id: string, revised: boolean): Promise<void> => {
    const data = await salesChart(page, revised);
    await db.query(
      `WITH sent AS (
        INSERT INTO messages (id, conversation_id, author_kind, author_id, text, at)
        SELECT $1, id, 'agent', 'artist', $1, $2 FROM conversations WHERE kind = 'channel' AND name = 'geral'
        RETURNING id
      )
      INSERT INTO message_attachments (id, message_id, ordinal, kind, name, mime, size, data, created_at)
      SELECT $1, id, 0, 'image', 'resumo.png', 'image/png', octet_length($3::bytea), $3, $2 FROM sent`,
      [id, Date.now(), data]
    );
  };
  const first = randomUUID();
  const latest = randomUUID();
  await attach(first, false);
  await page.locator(".sidebar [data-hub=operations]").click();
  await page.getByRole("tab", { name: "Uso", exact: true }).click();
  const free = page.getByRole("button", {
    name: "Liberar espaço: Só da equipe",
  });
  await free.click();
  const confirm = page.getByRole("button", { name: "Apagar arquivos" });
  await confirm.waitFor();
  // The server can compare a version that the new tabs never loaded in chat.
  await db.query(
    `INSERT INTO messages (id, conversation_id, author_kind, author_id, text, at)
     SELECT gen_random_uuid(), id, 'agent', 'artist', 'Relatório ' || n, $1
     FROM conversations CROSS JOIN generate_series(1, $2::int) AS n
     WHERE kind = 'channel' AND name = 'geral'`,
    [Date.now(), gap]
  );
  await attach(latest, true);
  const preview = async (label: string) => {
    const tab = await page.context().newPage();
    tab.setDefaultTimeout(15_000);
    await firstNavigation(tab, new URL(page.url()).origin);
    await tab.locator(".sidebar").getByText("geral", { exact: true }).click();
    const images = tab.locator(".artifact-image__show");
    await images.last().waitFor();
    await expect(images.count()).resolves.toBe(gap > 0 ? 1 : 2);
    await images.last().press("Enter");
    await tab
      .locator(".lightbox")
      .getByRole("button", { name: "Pedir uma mudança" })
      .press("Enter");
    const panel = tab.locator(".side-panel--work");
    await panel.locator(".picture__image:enabled").press("Enter");
    await panel.locator("textarea").fill("Trocar a cor");
    await panel.locator("textarea").press("Enter");
    await panel.getByRole("checkbox").check();
    await panel.getByRole("button", { name: label }).press("Enter");
    await panel.locator(".picture__versions").waitFor();
    await expect(panel.locator(".picture__image").count()).resolves.toBe(0);
    return panel;
  };
  const pair = await preview("Comparar");
  const older = await preview("Versão 1");
  await pair.locator(".picture__pair img").last().waitFor();
  await older.locator(".picture__sheet img").waitFor();
  await confirm.click();
  await page.getByText(/Espaço liberado/u).waitFor();
  await Promise.all(
    [pair, older].map(async (panel) => {
      await panel.locator(".picture__image:enabled").waitFor();
      await panel.getByRole("button", { name: "1. Trocar a cor" }).waitFor();
      await panel
        .locator("input[type=checkbox]:enabled:not(:checked)")
        .waitFor();
      await expect(
        panel.getByRole("button", { name: "Enviar", exact: true }).isDisabled()
      ).resolves.toBe(true);
      await expect(panel.locator(".picture__versions").count()).resolves.toBe(
        0
      );
    })
  );
  const files = await db.query(
    "SELECT id FROM message_attachments WHERE id IN ($1, $2)",
    [first, latest]
  );
  expect(files.rows).toStrictEqual([{ id: latest }]);

  // Losing the selected file itself must instead remove both drafts.
  await free.click();
  await confirm.click();
  await pair.waitFor({ state: "detached" });
  await older.waitFor({ state: "detached" });
}

async function refusedAfterRefresh(page: Page): Promise<void> {
  const panel = page.locator(".side-panel--work");
  const note = panel.getByText("Somar os valores");
  const field = panel.locator("textarea");
  const allow = panel.getByRole("checkbox");
  const refresh = async (route: Route) => {
    const body: unknown = route.request().postDataJSON();
    if (isRecord(body) && body.method === "sendMessage") {
      await registerElsewhere(page);
      await panel.locator('.work-panel__body[aria-busy="false"]').waitFor();
    }
    await route.fallback();
  };
  await note.press("Enter");
  await field.fill("Somar os valores @outro");
  await field.press("Enter");
  await page.route("**/rpc?*", refresh);
  try {
    await allow.check();
    await panel
      .getByRole("button", { name: "Enviar", exact: true })
      .press("Enter");
    await panel.locator("input[type=checkbox]:enabled:not(:checked)").waitFor();
    expect
      .soft(
        await panel.getByText(/chama agentes que você não escolheu/u).count()
      )
      .toBe(1);
  } finally {
    await page.unroute("**/rpc?*", refresh);
  }
  await note.press("Enter");
  await field.fill("Somar os valores");
  await field.press("Enter");
  await expect(panel.getByRole("status").count()).resolves.toBe(0);
}

// The send is held only on the way to the server. The owner pauses through
// another real page, and the transaction itself must refuse the stale send.
async function pauseDuringChange(page: Page, db: Pool): Promise<void> {
  const admin = await page.context().newPage();
  const panel = page.locator(".side-panel--work");
  const note = panel.getByText("Somar os valores");
  const allow = panel.getByRole("checkbox");
  const send = panel.getByRole("button", { name: "Enviar", exact: true });
  const reads: string[] = [];
  const writes: string[] = [];
  const track = loseWriteAnswers(page, reads, writes);
  let observer = page;
  const pause = async () => {
    await admin.locator(".workspace-picker__button").click();
    await admin
      .getByRole("menuitem", { name: "Pausar todos os agentes" })
      .click();
    await observer.locator(".paused-banner").waitFor();
    await panel.locator('.work-panel__body[aria-busy="false"]').waitFor();
  };
  const resume = async () => {
    await admin.locator(".paused-banner").click();
    await observer.locator(".paused-banner").waitFor({ state: "detached" });
    await panel.locator('.work-panel__body[aria-busy="false"]').waitFor();
  };
  const ready = async () => {
    await panel.locator("input[type=checkbox]:enabled:not(:checked)").waitFor();
    await note.waitFor();
    await expect(send.isDisabled()).resolves.toBe(true);
    await expect(
      panel.getByText(/agentes estão pausados/iu).count()
    ).resolves.toBe(0);
  };
  const requests = async () => {
    const { rows } = await db.query<{ id: unknown }>(
      `SELECT r.id FROM messages m LEFT JOIN agent_replies r ON r.request_id = m.id
       WHERE m.author_kind = 'person' AND m.text LIKE '%Somar os valores%'`
    );
    return rows.map(({ id }) => typeof id);
  };
  let resumeBeforeWrite = false;
  let refreshDuringWrite = false;
  const hold = async (route: Route): Promise<void> => {
    const body: unknown = route.request().postDataJSON();
    if (isRecord(body) && body.method === "sendMessage") {
      if (refreshDuringWrite) {
        await registerElsewhere(page);
        await panel.locator('.work-panel__body[aria-busy="false"]').waitFor();
      }
      await pause();
      if (resumeBeforeWrite) {
        await resume();
      }
    }
    await route.fallback();
  };
  const lateRead = async (route: Route): Promise<void> => {
    const body: unknown = route.request().postDataJSON();
    if (
      isRecord(body) &&
      body.method === "fileChange" &&
      isRecord(body.params) &&
      typeof body.params.clientId === "string"
    ) {
      await pause();
      await resume();
    }
    await route.fallback();
  };
  try {
    await firstNavigation(admin, new URL(page.url()).origin);
    await allow.check();
    await pause();
    await expect(note.count()).resolves.toBe(1);
    await panel.getByText("Os agentes estão pausados agora.").waitFor();
    await expect(allow.isChecked()).resolves.toBe(false);
    await expect(allow.isDisabled()).resolves.toBe(true);
    await expect(send.isDisabled()).resolves.toBe(true);
    await resume();
    await ready();
    // A read started before the pause cannot authorize a send after resumption.
    await allow.check();
    await page.route("**/rpc?*", lateRead);
    await send.press("Enter");
    await ready();
    await page.unroute("**/rpc?*", lateRead);
    expect
      .soft(await panel.getByText(/Confira a versão e o tamanho/u).count())
      .toBe(0);
    await expect(requests()).resolves.toStrictEqual([]);
    await allow.check();
    await page.route("**/rpc?*", hold);
    await send.press("Enter");
    await panel
      .getByText(/O dono ou um administrador pode retomá-los/u)
      .waitFor();
    await page.unroute("**/rpc?*", hold);
    await expect(requests()).resolves.toStrictEqual([]);
    await resume();
    await ready();
    // A complete pause and resume while the write is in transit must
    // invalidate its permission, even though the agent can now answer.
    resumeBeforeWrite = true;
    await page.route("**/rpc?*", hold);
    await allow.check();
    await send.press("Enter");
    await panel
      .getByRole("status")
      .filter({ hasText: /retomados|Enviado pra/u })
      .waitFor();
    await page.unroute("**/rpc?*", hold);
    await expect(requests()).resolves.toStrictEqual([]);
    await ready();
    // The last read can catch a missed pause before any write. Its warning
    // must leave with the pause, without blaming the chosen file.
    observer = admin;
    await page.evaluate(() => {
      document.documentElement.dataset.dropPauses = "0";
    });
    await allow.check();
    await pause();
    await page.locator('html[data-drop-pauses="1"]').waitFor();
    await send.press("Enter");
    await page.locator(".paused-banner").waitFor();
    await page.evaluate(() => {
      delete document.documentElement.dataset.dropPauses;
    });
    observer = page;
    await resume();
    await ready();
    await expect(panel.getByRole("status").count()).resolves.toBe(0);
    // The editor heard the pause but missed only the resume. An unrelated
    // computer refresh and an explicit recheck must each restore the draft.
    const missResume = async () => {
      observer = page;
      await allow.check();
      await pause();
      await expect(allow.isDisabled()).resolves.toBe(true);
      await page.evaluate(() => {
        document.documentElement.dataset.dropPauses = "0";
      });
      observer = admin;
      await resume();
      await page.locator('html[data-drop-pauses="1"]').waitFor();
      await page.evaluate(() => {
        delete document.documentElement.dataset.dropPauses;
      });
    };
    await missResume();
    await registerElsewhere(page);
    await panel.locator('.work-panel__body[aria-busy="false"]').waitFor();
    await expect(allow.isEnabled()).resolves.toBe(true);
    await expect(page.locator(".paused-banner").count()).resolves.toBe(0);
    await ready();
    await missResume();
    await panel.getByRole("button", { name: "Tentar de novo" }).press("Enter");
    await ready();
    await expect(page.locator(".paused-banner").count()).resolves.toBe(0);
    await expect(requests()).resolves.toStrictEqual([]);
    // This time only the admin sees the two events. The refusal itself
    // must trigger a fresh offer before the person confirms once more.
    observer = admin;
    await page.evaluate(() => {
      document.documentElement.dataset.dropPauses = "0";
    });
    await page.route("**/rpc?*", hold);
    await allow.check();
    await send.press("Enter");
    await page.locator('html[data-drop-pauses="2"]').waitFor();
    await ready();
    await page.unroute("**/rpc?*", hold);
    // A full cycle missed before the last read uses the page's translation.
    await allow.check();
    await pause();
    await resume();
    await page.locator('html[data-drop-pauses="4"]').waitFor();
    await send.press("Enter");
    await ready();
    await panel
      .getByRole("status")
      .filter({ hasText: "Os agentes foram pausados e retomados." })
      .waitFor();
    // Hold the write through the pause alone. The refusal must lead to
    // a disabled editor even without an event, then a single new consent.
    resumeBeforeWrite = false;
    await page.route("**/rpc?*", hold);
    await allow.check();
    await send.press("Enter");
    await page.locator('html[data-drop-pauses="5"]').waitFor();
    await panel.getByRole("button", { name: "Tentar de novo" }).waitFor();
    await page.unroute("**/rpc?*", hold);
    await expect(allow.isDisabled()).resolves.toBe(true);
    await page.locator(".paused-banner").waitFor();
    await resume();
    await page.locator('html[data-drop-pauses="6"]').waitFor();
    await panel.getByRole("button", { name: "Tentar de novo" }).press("Enter");
    await ready();
    await expect(panel.getByRole("status").count()).resolves.toBe(0);
    // An unrelated refresh between the final read and the missed pause
    // cannot make the write refusal irrelevant to this same open draft.
    refreshDuringWrite = true;
    await page.route("**/rpc?*", hold);
    await allow.check();
    await send.press("Enter");
    await page.locator('html[data-drop-pauses="7"]').waitFor();
    await page.locator(".paused-banner").waitFor();
    await page.unroute("**/rpc?*", hold);
    await expect(allow.isDisabled()).resolves.toBe(true);
    await resume();
    await page.locator('html[data-drop-pauses="8"]').waitFor();
    await panel.getByRole("button", { name: "Tentar de novo" }).press("Enter");
    await ready();
    await expect(panel.getByRole("status").count()).resolves.toBe(0);
    // This time both the pause event and the write refusal are lost.
    // A missing receipt keeps the request ID but must not leave consent on.
    refreshDuringWrite = false;
    await page.route("**/rpc?*", track);
    await page.route("**/rpc?*", hold);
    await allow.check();
    await send.press("Enter");
    await page.locator('html[data-answer-lost="true"]').waitFor();
    await page.unroute("**/rpc?*", hold);
    await page.evaluate(() => window.dispatchEvent(new Event("lost-answer")));
    await panel.getByText(/Não deu pra confirmar/u).waitFor();
    await page.locator(".paused-banner").waitFor();
    await expect(allow.isDisabled()).resolves.toBe(true);
    expect(reads).toHaveLength(2);
    expect(writes).toStrictEqual([reads[0]]);
    await resume();
    await page.locator('html[data-drop-pauses="10"]').waitFor();
    await panel.getByRole("button", { name: "Tentar de novo" }).press("Enter");
    await ready();
    await expect(requests()).resolves.toStrictEqual([]);
    // This second explicit attempt commits. Its receipt also discovers
    // a pause that started after the write, before the recovery read.
    await page.evaluate(() => {
      delete document.documentElement.dataset.answerLost;
    });
    await allow.press("Space");
    await send.press("Enter");
    await page.locator('html[data-answer-lost="true"]').waitFor();
    await expect(requests()).resolves.toStrictEqual(["string"]);
    await pause();
    await page.locator('html[data-drop-pauses="11"]').waitFor();
    await page.evaluate(() => window.dispatchEvent(new Event("lost-answer")));
    await panel.getByText("Enviado pra Escritor").waitFor();
    await panel.locator('.work-panel__body[aria-busy="false"]').waitFor();
    expect(writes).toStrictEqual([reads[0], reads[0]]);
    expect(reads).toStrictEqual([reads[0], reads[0], reads[0], reads[0]]);
    await panel.locator(".patch__line").nth(24).press("Enter");
    await panel.locator("textarea").fill("Somar os valores de amanhã");
    await panel.locator("textarea").press("Enter");
    await expect(allow.isDisabled()).resolves.toBe(true);
    await expect(send.isDisabled()).resolves.toBe(true);
    await page.locator(".paused-banner").waitFor();
    await resume();
    await page.locator('html[data-drop-pauses="12"]').waitFor();
    await panel.getByRole("button", { name: "Tentar de novo" }).press("Enter");
    await ready();
    await expect(requests()).resolves.toStrictEqual(["string"]);
  } finally {
    await page.unroute("**/rpc?*", track);
    await page.unroute("**/rpc?*", lateRead);
    await page.unroute("**/rpc?*", hold);
    await admin.close();
  }
}

export async function noteOnLongFile(page: Page, db: Pool): Promise<void> {
  await page.setViewportSize({ height: 720, width: 1280 });
  await db.query(
    "INSERT INTO agents (id, name, handle, instructions, created_at, updated_at) VALUES ('writer', 'Escritor', 'escritor', '', 1, 1), ('other', 'Outro', 'outro', '', 1, 1)"
  );
  await db.query(
    `WITH sent AS (
      INSERT INTO messages (id, conversation_id, author_kind, author_id, text, at)
      SELECT $1, id, 'agent', 'writer', 'Exemplo', $2 FROM conversations WHERE kind = 'channel' AND name = 'geral'
      RETURNING id
    )
    INSERT INTO message_attachments (id, message_id, ordinal, kind, name, mime, size, data, created_at)
    SELECT $1, id, 0, 'text', 'lista.py.txt', 'text/plain; charset=utf-8', octet_length($3::bytea), $3, $2 FROM sent`,
    [randomUUID(), Date.now(), Buffer.from("total += 1\n".repeat(100))]
  );
  await allowStreamLoss(page);
  await page.reload();
  await page.locator(".sidebar").getByText("geral", { exact: true }).click();
  await page
    .locator(".artifact-card", { hasText: "lista.py.txt" })
    .getByRole("button", { name: "Pedir uma mudança" })
    .press("Enter");
  const panel = page.locator(".side-panel--work");
  const lines = panel.locator(".patch__line");
  await lines.nth(22).press("Tab");
  await expect(
    lines.nth(23).evaluate((el) => el === document.activeElement)
  ).resolves.toBe(true);
  await page.keyboard.press("Enter");
  const field = panel.locator("textarea");
  await field.waitFor();
  await page.keyboard.insertText("Somar os valores");
  await panel.getByRole("checkbox").waitFor();
  await expect(field.inputValue()).resolves.toBe("Somar os valores");
  await expect
    .poll(
      async () =>
        await field.evaluate((el) => {
          const box = el.getBoundingClientRect();
          return (
            document.elementFromPoint(
              box.x + box.width / 2,
              box.y + box.height / 2
            ) === el
          );
        })
    )
    .toBe(true);
  await page.keyboard.press("Enter");
  await panel.getByText("Somar os valores").waitFor();
  await refusedAfterRefresh(page);
  await pauseDuringChange(page, db);
}
