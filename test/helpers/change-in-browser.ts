// The built PostgreSQL server, Chromium and the local provider fixture.
// Check the original and the drawing independently of what the page claims.
import { createHash } from "node:crypto";
import path from "node:path";

import type { Pool } from "pg";
import type { Page } from "playwright";
import { expect } from "vitest";

const digest = (data: Buffer): string =>
  createHash("sha256").update(data).digest("hex").slice(0, 16);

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
    await submit.press("Enter");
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
  await shot("compare");
  await panel.getByRole("button", { name: "Versão 1" }).click();
  const point = panel.locator(".picture__image");
  await point.press("ArrowLeft");
  await point.press("Enter");
  await note("Aumente o título");
  await point.click({ position: { x: 36, y: 42 } });
  await note("Use azul");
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
  await note("Renomeie a função");
  await lines.nth(1).click();
  await note("Some as taxas");
  await shot("code");
  await send(before + 1);
  await page.getByText("Código e linhas conferidos").waitFor();
}
