// Separate entry point and process. Mount only the directory configuration,
// portal mail settings and optional public brand. No tenant state or DB.
import { readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";

import { smtpMailer } from "../core/mail/smtp";
import { langOf, setLang, setProductName } from "../shared/lang";
import { brandAt, loadServerBrand, productAt } from "./brand";
import { cloudConfig } from "./cloud-config";
import { cloudDirectory } from "./cloud-directory";
import { CloudEntry } from "./cloud-entry";
import { cloudHttp } from "./cloud-http";
import { BASE_HEADERS, visitorAddress } from "./guard";
import { mailConfig } from "./mail-config";

async function start(): Promise<void> {
  const { env } = process;
  const file = env.PLIK_CLOUD_FILE;
  const port = Number(env.TUCANO_PORT ?? 7337);
  const host = env.TUCANO_HOST ?? "127.0.0.1";
  const mail = mailConfig(env);
  if (
    file === undefined ||
    !path.isAbsolute(file) ||
    !mail ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65_535
  ) {
    throw new Error("Missing configuration");
  }
  const info = await stat(file);
  if (!info.isFile() || info.size > 65_536) {
    throw new Error("Bad directory");
  }
  const input: unknown = JSON.parse(
    await readFile(file, {
      encoding: "utf-8",
      signal: AbortSignal.timeout(3000),
    })
  );
  const config = cloudConfig(input);
  const brand = brandAt(
    loadServerBrand({
      brandDir: env.BRAND_DIR,
      pageDir: path.join(import.meta.dirname, "..", "renderer"),
      product: productAt(path.join(import.meta.dirname, "..", "..")),
    }),
    "/"
  );
  setLang(langOf(env.TUCANO_LOCALE));
  setProductName(brand.public.name);
  const mailer = smtpMailer(mail, brand.public.name);
  const door = new CloudEntry(config, {
    directory: cloudDirectory(),
    send: async (message) => {
      await mailer.send(message);
    },
    warn: (event) => {
      process.stderr.write(`Cloud ${event} unavailable\n`);
    },
  });
  const portal = {
    brand,
    door,
    origin: config.origin,
    address: visitorAddress(env),
  };
  const timer = setInterval(() => {
    door.sweep();
  }, 60_000);
  timer.unref();
  const server = createServer(
    { headersTimeout: 10_000, requestTimeout: 15_000 },
    (req, res) => {
      if (
        req.method === "HEAD" &&
        req.url === "/readyz" &&
        ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(
          req.socket.remoteAddress ?? ""
        )
      ) {
        res.writeHead(204, BASE_HEADERS).end();
        return;
      }
      cloudHttp(portal, req, res).catch(() => {
        if (!res.headersSent) {
          res.writeHead(503, BASE_HEADERS).end();
        }
      });
    }
  );
  server.setTimeout(30_000);
  server.listen(port, host);
  const close = (): void => {
    server.close(() => {
      mailer.close();
    });
  };
  process.once("SIGINT", close);
  process.once("SIGTERM", close);
}

start().catch(() => {
  process.stderr.write(
    "Cannot start the Cloud sign-in service. Check the directory, brand and SMTP settings.\n"
  );
  process.exitCode = 1;
});
