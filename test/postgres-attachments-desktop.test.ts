// A conversation's files in the desktop app: a picture picked with the clip, a
// PDF dropped on the window and a text pasted, each seen in the conversation,
// the PDF open in the panel under the sandbox it is served with, and saved with
// its own name and bytes. The built app against the built server. Needs
// `npm run build`, a screen and Docker: runs only with POSTGRES_PROOF=1.
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { _electron as electron } from "playwright";
import type { ElectronApplication } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { blocksOf } from "../src/core/made-files/blocks";
import { pdfOf } from "../src/core/made-files/pdf";
import { pairingLink } from "../src/shared/servers";
import { builtServer, builtServerReady } from "./helpers/built-server";
import type { BuiltServer } from "./helpers/built-server";
import { withoutFirstSetup } from "./helpers/first-setup";
import { waitFor } from "./helpers/postgres-page";

const REPO = path.join(import.meta.dirname, "..");
const SHOTS = process.env.ATTACHMENTS_SHOTS ?? "";
const ready =
  builtServerReady &&
  existsSync(path.join(REPO, "out/main/index.js")) &&
  (process.platform !== "linux" || process.env.DISPLAY !== undefined);

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);
const about = { lang: "pt-BR", title: "Contrato" } as const;
const PDF =
  pdfOf(blocksOf("# Contrato\n\nVale a partir de segunda.").blocks, about) ??
  Buffer.alloc(0);
const FIELD = "document.querySelector('.composer__field textarea')";
const card = (name: string): string =>
  `[...document.querySelectorAll('.artifact-card')].find((c) => c.textContent.includes('${name}'))`;
const button = (name: string, what: string): string =>
  `[...(${card(name)}?.querySelectorAll('button') ?? [])].find((b) => (b.getAttribute('aria-label') ?? b.textContent).trim().startsWith('${what}'))`;

describe.skipIf(!ready)("a conversation's files in the desktop app", () => {
  let server: BuiltServer;
  let app: ElectronApplication;
  const files = mkdtempSync(path.join(tmpdir(), "popos-desktop-files-"));
  const saved = mkdtempSync(path.join(tmpdir(), "popos-desktop-saved-"));

  // What the server's page inside the app's window answers.
  const inServer = async (script: string): Promise<string> =>
    await app.evaluate(
      async ({ webContents }, { js, origin }) => {
        const view = webContents
          .getAllWebContents()
          .find((contents) => contents.getURL().startsWith(origin));
        const said: unknown = await view?.executeJavaScript(js, true);
        return String(said);
      },
      { js: script, origin: server.url }
    );
  const seen = async (what: string, script: string): Promise<void> => {
    await waitFor(
      what,
      async () => (await inServer(`String(!!(${script}))`)) === "true"
    );
  };
  const press = async (name: string, what: string): Promise<void> => {
    await seen(`${what} on ${name}`, button(name, what));
    await inServer(`${button(name, what)}.click()`);
  };
  // As the browser itself does it, from the disk.
  const throughBrowser = async (
    commands: [string, Record<string, unknown>][]
  ): Promise<void> => {
    await app.evaluate(
      async ({ webContents }, { asked, origin }) => {
        const view = webContents
          .getAllWebContents()
          .find((contents) => contents.getURL().startsWith(origin));
        view?.debugger.attach();
        try {
          for (const [method, params] of asked) {
            // oxlint-disable-next-line no-await-in-loop -- each follows the one before
            await view?.debugger.sendCommand(method, params);
          }
        } finally {
          view?.debugger.detach();
        }
      },
      { asked: commands, origin: server.url }
    );
  };
  const drop = async (file: string): Promise<void> => {
    const middle = await inServer(
      `(() => { const b = ${FIELD}.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2].join(' ') })()`
    );
    const [x, y] = middle.split(" ").map(Number);
    const data = { dragOperationsMask: 1, files: [file], items: [] };
    await throughBrowser(
      ["dragEnter", "dragOver", "drop"].map((type) => [
        "Input.dispatchDragEvent",
        { data, type, x, y },
      ])
    );
  };
  // The clip: the file its window would have picked.
  const pick = async (file: string): Promise<void> => {
    await app.evaluate(
      async ({ webContents }, { origin, picked }) => {
        const view = webContents
          .getAllWebContents()
          .find((contents) => contents.getURL().startsWith(origin));
        view?.debugger.attach();
        try {
          const found: unknown = await view?.debugger.sendCommand(
            "Runtime.evaluate",
            {
              expression:
                "document.querySelector('.composer input[type=\"file\"]')",
            }
          );
          const [, clip] =
            /"objectId":"(?<id>[^"]+)"/u.exec(JSON.stringify(found)) ?? [];
          await view?.debugger.sendCommand("DOM.setFileInputFiles", {
            files: [picked],
            objectId: clip,
          });
        } finally {
          view?.debugger.detach();
        }
      },
      { origin: server.url, picked: file }
    );
  };
  const sendIt = async (waiting: string): Promise<void> => {
    await seen("the file in the field", waiting);
    await inServer(
      `${FIELD}.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' }))`
    );
  };
  // How much of the panel's file is the white of paper. The viewer is grey
  // until it draws the page, and one that was refused stays without it.
  const paper = async (): Promise<number> => {
    const place = await inServer(
      "(() => { const b = document.querySelector('.side-panel iframe').getBoundingClientRect(); return [b.x, b.y, b.width, b.height].map(Math.round).join(' ') })()"
    );
    const [x = 0, y = 0, width = 0, height = 0] = place.split(" ").map(Number);
    const seenNow = await app.evaluate(
      async ({ webContents }, { origin, rect }) => {
        const view = webContents
          .getAllWebContents()
          .find((contents) => contents.getURL().startsWith(origin));
        const picture = await view?.capturePage(rect);
        const dots = picture?.toBitmap() ?? new Uint8Array();
        let white = 0;
        for (let dot = 0; dot < dots.length; dot += 4) {
          if (dots[dot] === 255 && dots[dot + 1] === 255) {
            white += 1;
          }
        }
        return {
          png: picture?.toPNG().toString("base64") ?? "",
          share: white / Math.max(1, dots.length / 4),
        };
      },
      { origin: server.url, rect: { height, width, x, y } }
    );
    if (SHOTS !== "") {
      writeFileSync(
        path.join(SHOTS, "desktop-pdf.png"),
        Buffer.from(seenNow.png, "base64")
      );
    }
    return seenNow.share;
  };

  beforeAll(async () => {
    writeFileSync(path.join(files, "quadro.png"), PNG);
    writeFileSync(path.join(files, "contrato.pdf"), PDF);
    server = await builtServer("Pomar");
    server.command("owner", "Ana Prado");
    await server.start({});
    await withoutFirstSetup(server.admin);
    const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
    app = await electron.launch({
      args: [".", "--use-mock-keychain", "--background"],
      cwd: REPO,
      env: {
        ...env,
        TUCANO_DATA: mkdtempSync(path.join(tmpdir(), "popos-desktop-att-")),
        TUCANO_LOCALE: "pt-BR",
      },
    });
    await app.firstWindow();
    // It asks whether to sign in on this server, and where to save a file.
    await app.evaluate(({ app: self, dialog }, folder) => {
      dialog.showMessageBox = async () => {
        // Too soon after the question came up, no yes counts.
        // oxlint-disable-next-line promise/avoid-new -- a short wait
        await new Promise((resolve) => {
          setTimeout(resolve, 1000);
        });
        return { checkboxChecked: false, response: 0 };
      };
      self.on("session-created", (session) => {
        session.on("will-download", (_event, item) => {
          item.setSavePath(`${folder}/${item.getFilename()}`);
        });
      });
    }, saved);
    const code =
      /\?code=(?<code>[\w-]+)/u.exec(server.command("pair"))?.groups?.code ??
      "";
    await app.evaluate(
      ({ app: self }, url) => {
        self.emit("open-url", { preventDefault: () => true }, url);
      },
      pairingLink({ code, origin: server.url })
    );
    await seen("the conversation", FIELD);
  }, 300_000);

  afterAll(async () => {
    await app?.close();
    await server?.clean();
  }, 120_000);

  it("archives and reopens a thread in the connected desktop window", async () => {
    const compose = async (selector: string, text: string) => {
      await seen("a composer", selector);
      await inServer(`(() => {
        const field = ${selector}
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field, '${text}')
        field.dispatchEvent(new Event('input',{bubbles:true}))
      })()`);
      await seen("the words", `${selector}.value === '${text}'`);
      await inServer(
        `${selector}.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' }))`
      );
    };
    const click = async (selector: string) => {
      await seen("a button", selector);
      await inServer(`${selector}.click()`);
    };
    const panel =
      "document.querySelector('.side-panel--thread .composer__field textarea')";
    const folded = "document.querySelector('.thread-shelved')";
    const archive =
      "document.querySelector('.side-panel--thread [aria-label=\"Arquivar thread\"]')";
    await compose(FIELD, "Pomar da vila");
    await click("document.querySelector('.msg__reply')");
    await compose(panel, "Chegaram as mudas");
    await click(archive);
    await seen("the folded thread", folded);
    await click("document.querySelector('.thread-shelved .link')");
    await seen("the thread back in the conversation", `!${folded}`);
    await click("document.querySelector('.msg__reply')");
    await click(archive);
    await click("document.querySelector('.thread-shelved__open')");
    await seen(
      "the earlier reply",
      "document.querySelector('.side-panel--thread')?.textContent.includes('Chegaram as mudas')"
    );
    await compose(panel, "Podemos plantar");
    await seen("the thread back after a reply", `!${folded}`);
    await click(
      "document.querySelector('.side-panel--thread [aria-label=\"Fechar a thread\"]')"
    );
    const savedRows = await server.admin.query<{
      thread_archived_at: string | null;
    }>("SELECT thread_archived_at FROM messages WHERE text = 'Pomar da vila'");
    expect(savedRows.rows).toStrictEqual([{ thread_archived_at: null }]);
  }, 60_000);

  it("are attached, seen and saved", async () => {
    await pick(path.join(files, "quadro.png"));
    await sendIt("document.querySelector('.composer__image img')");
    await seen(
      "the picture",
      "[...document.querySelectorAll('.artifact-image img')].some((i) => i.complete && i.naturalWidth === 1)"
    );

    await drop(path.join(files, "contrato.pdf"));
    await sendIt(
      "document.querySelector('.composer__file-name')?.textContent.includes('contrato.pdf')"
    );
    await seen("the PDF", card("contrato.pdf"));

    await inServer(`(() => {
      const data = new DataTransfer()
      data.items.add(new File(['linha 1\\n'], 'notas.txt', { type: 'text/plain' }))
      ${FIELD}.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }))
    })()`);
    await sendIt(
      "document.querySelector('.composer__file-name')?.textContent.includes('notas.txt')"
    );
    await seen("the text", card("notas.txt"));

    // The PDF opens in Chromium's own viewer, under the sandbox it is served with.
    await press("contrato.pdf", "Abrir");
    await seen("the panel", "document.querySelector('.side-panel iframe')");
    await waitFor("the PDF's page", async () => (await paper()) > 0.3);

    await press("contrato.pdf", "Baixar");
    await waitFor("the saved PDF", () =>
      readdirSync(saved).includes("contrato.pdf")
    );
    await expect
      .poll(() => readFileSync(path.join(saved, "contrato.pdf")).equals(PDF))
      .toBeTruthy();
    await press("notas.txt", "Abrir");
    await seen(
      "the text's words",
      "document.querySelector('.side-panel__text')?.textContent.includes('linha 1')"
    );
  }, 120_000);
});
