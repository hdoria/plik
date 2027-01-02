// The panel itself (docs/installations-panel.md): who comes in, which server is
// heard, what the pages say, and that neither side opens the other. A real
// process's door on 127.0.0.1, with made-up servers.
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Logged } from "../src/server/panel/door";
import { obey, settingsOf, startPanel } from "../src/server/panel/start";
import type { Running, Settings } from "../src/server/panel/start";
import type { Summary } from "../src/server/panel/summary";
import {
  DOWN,
  measuredNothing,
  telling,
  wellOne,
} from "./helpers/panel-servers";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const START = Date.UTC(2027, 0, 1, 12);

let folder = "";
let now = START;
let panel: Running;
let logged: Logged[] = [];

const settings = (more: Partial<Settings> = {}): Settings => ({
  folder,
  host: "127.0.0.1",
  origin: "https://panel.example.com",
  port: 0,
  timeZone: "UTC",
  ...more,
});
const command = (...args: string[]): string => {
  const said = obey(args, settings(), now);
  if (said === undefined) {
    throw new Error(`There is no command ${args.join(" ")}`);
  }
  return said;
};
const keyIn = (said: string): string =>
  /^PLIK_PANEL_KEY=(?<key>.+)$/mu.exec(said)?.groups?.key ?? "";
const codeIn = (said: string): string =>
  /#(?<code>\S+)/u.exec(said)?.groups?.code ?? "";

interface Answer {
  headers: Record<string, string | string[] | undefined>;
  status: number;
  text: string;
}
const ask = async (
  at: string,
  o: {
    body?: string;
    headers?: Record<string, string>;
    method?: string;
  } = {}
): Promise<Answer> =>
  await new Promise((resolve, reject) => {
    const sent = request(
      {
        agent: false,
        headers: o.headers,
        host: "127.0.0.1",
        method: o.method ?? "GET",
        path: at,
        port: panel.port,
      },
      (response) => {
        let text = "";
        response.setEncoding("utf-8");
        response.on("data", (more: string) => {
          text += more;
        });
        response.on("end", () => {
          resolve({
            headers: response.headers,
            status: response.statusCode ?? 0,
            text,
          });
        });
      }
    );
    sent.on("error", reject);
    sent.end(o.body);
  });

const tell = async (
  key: string,
  summary: unknown,
  headers: Record<string, string> = {}
): Promise<number> => {
  const answer = await ask("/report", {
    body: typeof summary === "string" ? summary : JSON.stringify(summary),
    headers: { authorization: `Bearer ${key}`, ...headers },
    method: "POST",
  });
  expect(answer.text).toBe("");
  return answer.status;
};
const post = async (
  at: string,
  body: string,
  headers: Record<string, string> = {}
): Promise<Answer> =>
  await ask(at, {
    body,
    headers: { origin: "https://panel.example.com", ...headers },
    method: "POST",
  });
const cookieIn = ({ headers }: Answer): string =>
  String(headers["set-cookie"]).split(";", 1)[0] ?? "";
const letIn = async (name = "Ana"): Promise<string> => {
  const came = await post(
    "/enter",
    `code=${codeIn(command("person", "link", name))}`
  );
  expect(came.status).toBe(303);
  return cookieIn(came);
};
const page = async (cookie: string, at = "/"): Promise<Answer> =>
  await ask(at, { headers: { "accept-language": "en", cookie } });
const well = (slug: string): Summary => telling(now, [wellOne(slug, now)]);
// What a person reads, without the markup.
const words = ({ text }: Answer): string =>
  text
    .replaceAll(/<style>.*?<\/style>|<script>.*?<\/script>/gsu, "")
    .replaceAll(/<[^>]+>/gu, " ")
    .replaceAll(/\s+/gu, " ");

beforeEach(async () => {
  folder = path.join(mkdtempSync(path.join(tmpdir(), "panel-")), "data");
  now = START;
  logged = [];
  panel = await startPanel(
    settings(),
    (line) => {
      logged.push(line);
    },
    () => now
  );
});
afterEach(async () => {
  await panel.close();
  rmSync(path.dirname(folder), { force: true, recursive: true });
});

describe("who looks", () => {
  it("nobody, until someone is let in, and the page says nothing of what there is", async () => {
    const key = keyIn(command("server", "add", "north-host"));
    await expect(tell(key, well("acme"))).resolves.toBe(204);
    for (const at of ["/", "/servers/north-host", "/servers/none", "/else"]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one at a time reads better when it fails
      const closed = await page("", at);
      expect(closed.status).toBe(401);
      expect(closed.text).not.toMatch(/north-host|acme/u);
      expect(closed.text).toContain('name="code"');
    }
    for (const code of ["", "x", key]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- as above
      const refused = await post("/enter", `code=${code}`);
      expect(refused.status).toBe(403);
      expect(refused.headers["set-cookie"]).toBeUndefined();
    }
  });

  it("a link opens one browser once, within the hour", async () => {
    const code = codeIn(command("person", "link", "Ana"));
    const came = await post("/enter", `code=${code}`);
    expect(came.headers.location).toBe("/");
    expect(String(came.headers["set-cookie"])).toMatch(
      /^__Host-plik-panel=[\w-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000; Secure$/u
    );
    const open = await page(cookieIn(came));
    expect(open.status).toBe(200);
    expect(words(open)).toContain("Ana");
    await expect(post("/enter", `code=${code}`)).resolves.toMatchObject({
      status: 403,
    });

    const first = codeIn(command("person", "link", "Ana"));
    const second = codeIn(command("person", "link", "Ana"));
    await expect(post("/enter", `code=${first}`)).resolves.toMatchObject({
      status: 403,
    });
    now += HOUR;
    await expect(post("/enter", `code=${second}`)).resolves.toMatchObject({
      status: 403,
    });
    // The browser that came in stays in.
    await expect(page(cookieIn(came))).resolves.toMatchObject({ status: 200 });
  });

  it("whoever is removed is out at once, and a new one of the same name is someone else", async () => {
    const ana = await letIn("Ana");
    const rui = await letIn("Rui");
    const unused = codeIn(command("person", "link", "Ana"));
    command("person", "remove", "ana");
    await expect(page(ana)).resolves.toMatchObject({ status: 401 });
    await expect(page(rui)).resolves.toMatchObject({ status: 200 });
    await expect(post("/enter", `code=${unused}`)).resolves.toMatchObject({
      status: 403,
    });
    await letIn("Ana");
    await expect(page(ana)).resolves.toMatchObject({ status: 401 });
  });

  it("a session ends in 30 days, or when its person leaves", async () => {
    const one = await letIn();
    const other = await letIn();
    const left = await post("/leave", "", { cookie: one });
    expect(String(left.headers["set-cookie"])).toContain("Max-Age=0");
    await expect(page(one)).resolves.toMatchObject({ status: 401 });
    now += 30 * DAY - 1;
    await expect(page(other)).resolves.toMatchObject({ status: 200 });
    now += 1;
    await expect(page(other)).resolves.toMatchObject({ status: 401 });
  });

  it("another site can't bring anyone in or out", async () => {
    const cookie = await letIn();
    const code = codeIn(command("person", "link", "Ana"));
    for (const origin of ["https://evil.example", "null", ""]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- each tries the same code
      const answers = await Promise.all([
        post("/enter", `code=${code}`, { origin }),
        post("/leave", "", { cookie, origin }),
      ]);
      expect(answers.map(({ status }) => status)).toStrictEqual([403, 403]);
    }
    await expect(page(cookie)).resolves.toMatchObject({ status: 200 });
  });

  it("the server's key opens no page, and the session tells nothing", async () => {
    const key = keyIn(command("server", "add", "north-host"));
    const cookie = await letIn();
    const asKey = await ask("/", {
      headers: {
        authorization: `Bearer ${key}`,
        cookie: `__Host-plik-panel=${key}`,
      },
    });
    expect(asKey.status).toBe(401);
    const session = cookie.split("=")[1] ?? "";
    await expect(tell(session, well("acme"), { cookie })).resolves.toBe(401);
    await expect(
      ask("/report", { headers: { authorization: `Bearer ${key}` } })
    ).resolves.toMatchObject({ status: 405, text: "" });
  });
});

describe("which server is heard", () => {
  it("only one with its own key, and it writes nothing but its own", async () => {
    const north = keyIn(command("server", "add", "north-host"));
    const south = keyIn(command("server", "add", "south-host"));
    const cookie = await letIn();
    // Both have an installation called acme.
    await expect(
      tell(north, telling(now, [wellOne("acme", now, DOWN)]))
    ).resolves.toBe(204);
    await expect(
      tell(south, {
        ...well("acme"),
        id: "north-host",
        name: "north-host",
        server: "north-host",
      })
    ).resolves.toBe(204);
    for (const wrong of ["", "x".repeat(43), `${north}x`, north.slice(1)]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- as above
      await expect(tell(wrong, well("initech"))).resolves.toBe(401);
    }
    const seen = words(await page(cookie));
    expect(seen).toContain("1 of 2 servers need a look.");
    expect(seen).toMatch(/north-host Problem .* acme Problem/u);
    expect(seen).toMatch(/south-host Well .* acme Well/u);
    expect(seen).not.toContain("initech");
    expect(words(await page(cookie, "/servers/south-host"))).toContain(
      "Nothing was wrong here so far."
    );
  });

  it("a key that was replaced or removed stops at once, also in the middle of a summary", async () => {
    const first = keyIn(command("server", "add", "north-host"));
    const second = keyIn(command("server", "key", "north-host"));
    await expect(tell(first, well("acme"))).resolves.toBe(401);
    await expect(tell(second, well("acme"))).resolves.toBe(204);

    const body = JSON.stringify(telling(now + 1, [wellOne("late", now)]));
    const status = await new Promise((resolve, reject) => {
      const sent = request(
        {
          headers: { authorization: `Bearer ${second}` },
          host: "127.0.0.1",
          method: "POST",
          path: "/report",
          port: panel.port,
        },
        (response) => {
          response.resume();
          resolve(response.statusCode);
        }
      );
      sent.on("error", reject);
      sent.write(body.slice(0, 20), () => {
        // The panel took the key and waits for the rest.
        setTimeout(() => {
          command("server", "remove", "north-host");
          sent.end(body.slice(20));
        }, 200);
      });
    });
    expect(status).toBe(401);
    expect(readdirSync(path.join(folder, "servers"))).toStrictEqual([]);
    // Another with the same name begins with nothing.
    command("server", "add", "north-host");
    const seen = words(await page(await letIn()));
    expect(seen).toContain("Waiting for the first news");
    expect(seen).not.toMatch(/acme|late/u);
  });

  it("keeps no key and no code, in its files or in its log", async () => {
    const key = keyIn(command("server", "add", "north-host"));
    const code = codeIn(command("person", "link", "Ana"));
    const came = await post("/enter", `code=${code}`);
    await tell(key, { nothing: key });
    await tell(key, well("acme"));
    const all = readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((one) => one.isFile())
      .map((one) => readFileSync(path.join(one.parentPath, one.name), "utf-8"))
      .join("\n");
    const cookie = cookieIn(came).split("=")[1] ?? "";
    expect(all).toContain("north-host");
    for (const secret of [key, code, cookie]) {
      expect(secret).toMatch(/^[\w-]{43}$/u);
      expect(all).not.toContain(secret);
      expect(JSON.stringify(logged)).not.toContain(secret);
    }
    expect(logged.map(({ name, what }) => [name, what])).toStrictEqual([
      [
        undefined,
        "no email is set, so nobody is told when a server goes quiet",
      ],
      ["Ana", "came in"],
      [
        "north-host",
        "refused a summary: format must be 1: the two are of other versions",
      ],
    ]);
  });

  it.skipIf(process.platform === "win32")(
    "only the user it runs as opens its files",
    async () => {
      const key = keyIn(command("server", "add", "north-host"));
      await tell(key, well("acme"));
      await letIn();
      for (const name of readdirSync(folder, { recursive: true })) {
        const { mode } = statSync(path.join(folder, String(name)));
        expect([String(name), mode % 0o100]).toStrictEqual([String(name), 0]);
      }
    }
  );

  it("what is too large, not understood or late changes nothing", async () => {
    const key = keyIn(command("server", "add", "north-host"));
    const cookie = await letIn();
    await expect(tell(key, well("acme"))).resolves.toBe(204);
    const { text: before } = await page(cookie);
    const late = telling(now - 1, [wellOne("old", now)]);
    const huge = `${JSON.stringify(late).slice(0, -1)},"more":"${"x".repeat(1_000_000)}"}`;
    await expect(tell(key, huge)).resolves.toBe(413);
    await expect(tell(key, "{")).resolves.toBe(400);
    await expect(tell(key, { ...late, format: 2 })).resolves.toBe(400);
    await expect(tell(key, late)).resolves.toBe(409);
    await expect(page(cookie)).resolves.toMatchObject({ text: before });
  });

  it("one that tells too often waits, and holds no other", async () => {
    const north = keyIn(command("server", "add", "north-host"));
    const south = keyIn(command("server", "add", "south-host"));
    for (let i = 0; i < 10; i += 1) {
      now += 1;
      // oxlint-disable-next-line eslint/no-await-in-loop -- in order
      await expect(tell(north, well("acme"))).resolves.toBe(204);
    }
    now += 1;
    await expect(tell(north, well("acme"))).resolves.toBe(429);
    await expect(tell(south, well("acme"))).resolves.toBe(204);
    now += MINUTE;
    await expect(tell(north, well("acme"))).resolves.toBe(204);
  });

  it("says no when it can't keep it, and shows what it has", async () => {
    const key = keyIn(command("server", "add", "north-host"));
    const cookie = await letIn();
    // Where the records go there is a file, as on a disk that takes nothing.
    writeFileSync(path.join(folder, "servers"), "");
    await expect(tell(key, well("acme"))).resolves.toBe(503);
    // Windows says that the record isn't there, and then can't make its folder.
    expect(logged.at(-1)?.what).toMatch(
      /^could not answer: (?:E[A-Z]+|[0-9a-f]+\.json can't be read)$/u
    );
    rmSync(path.join(folder, "servers"));
    expect(words(await page(cookie))).toContain("Waiting for the first news");
  });

  it("with who may come in damaged, nobody does and nobody is heard", async () => {
    const key = keyIn(command("server", "add", "north-host"));
    const cookie = await letIn();
    for (const damage of [
      "{",
      '{"format":1}',
      '{"format":1,"people":[{}],"servers":[]}',
    ]) {
      writeFileSync(path.join(folder, "access.json"), damage);
      // oxlint-disable-next-line eslint/no-await-in-loop -- one damage at a time
      const answers = await Promise.all([
        page(cookie),
        ask("/readyz", { method: "HEAD" }),
        post("/enter", "code=x"),
      ]);
      expect(answers.map(({ status }) => status)).toStrictEqual([
        503, 503, 503,
      ]);
      // oxlint-disable-next-line eslint/no-await-in-loop -- as above
      await expect(tell(key, well("acme"))).resolves.toBe(503);
      expect(() => command("list")).toThrow("access.json is damaged");
    }
  });

  it("with who came in damaged, nobody does, not with a link that was used", async () => {
    const code = codeIn(command("person", "link", "Ana"));
    const cookie = cookieIn(await post("/enter", `code=${code}`));
    for (const damage of ["{", '{"format":1}', '{"format":1,"sessions":[]}']) {
      writeFileSync(path.join(folder, "sessions.json"), damage);
      // oxlint-disable-next-line eslint/no-await-in-loop -- one damage at a time
      const answers = await Promise.all([
        page(cookie),
        post("/enter", `code=${code}`),
      ]);
      expect(answers.map(({ status }) => status)).toStrictEqual([503, 503]);
    }
  });

  it("a damaged record is put aside, and that server begins again", async () => {
    const key = keyIn(command("server", "add", "north-host"));
    const cookie = await letIn();
    await tell(key, well("acme"));
    const [name = ""] = readdirSync(path.join(folder, "servers"));
    writeFileSync(path.join(folder, "servers", name), '{"format":1,"last":{}}');
    expect(words(await page(cookie))).toContain("Waiting for the first news");
    expect(readdirSync(path.join(folder, "servers"))).toContain(
      `${name}.damaged`
    );
    await expect(tell(key, well("acme"))).resolves.toBe(204);
  });

  // Neither holds on Windows, and root reads everything.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "a good record that can't be read stays where it is, and what it knew too",
    async () => {
      const key = keyIn(command("server", "add", "north-host"));
      const cookie = await letIn();
      await tell(key, well("acme"));
      const [name = ""] = readdirSync(path.join(folder, "servers"));
      const file = path.join(folder, "servers", name);
      const good = readFileSync(file, "utf-8");
      chmodSync(file, 0o000);
      now += HOUR;
      // The server tells again on its next run.
      await expect(tell(key, well("acme"))).resolves.toBe(503);
      const closed = await page(cookie);
      expect(closed.status).toBe(503);
      expect(logged.at(-1)?.what).toBe(
        `could not answer: ${name} can't be read`
      );
      chmodSync(file, 0o600);
      expect(readdirSync(path.join(folder, "servers"))).toStrictEqual([name]);
      expect(readFileSync(file, "utf-8")).toBe(good);
      expect(words(await page(cookie))).toContain("No news since");
    }
  );
});

describe("what the pages say", () => {
  it("one without news isn't well, and shows how it was as what it was", async () => {
    const key = keyIn(command("server", "add", "north-host"));
    const cookie = await letIn();
    await tell(key, well("acme"));
    expect(words(await page(cookie))).toContain("The server is well.");
    now += 3 * HOUR;
    const silent = words(await page(cookie));
    expect(silent).toContain("The server needs a look.");
    expect(silent).toContain("No news since Jan 1, 12:00 PM UTC (3 hr).");
    expect(silent).toContain("acme As it was then");
    expect(silent).not.toContain("Well");
    // The age of the backup goes on.
    expect(silent).toContain("Backup 8 hr ago");
    expect(words(await page(cookie, "/servers/north-host"))).toContain(
      "No news from this server since Jan 1, 12:00 PM UTC (3 hr)"
    );
    await tell(key, well("acme"));
    expect(words(await page(cookie, "/servers/north-host"))).toContain(
      "No news from this server Jan 1, 12:00 PM UTC to Jan 1, 03:00 PM UTC (3 hr)"
    );
  });

  it("one that could measure nothing says so, and names no installation as well", async () => {
    const key = keyIn(command("server", "add", "north-host"));
    const cookie = await letIn();
    await tell(key, measuredNothing(now, ["acme", "globex"]));
    const seen = words(await page(cookie));
    expect(seen).toContain("north-host Not measured");
    expect(seen).toContain("Docker did not answer");
    expect(seen).toMatch(/acme Not measured globex Not measured/u);
    expect(seen).not.toContain("Well");
  });

  it("text from a server stays text, and only an https address is a link", async () => {
    const key = keyIn(command("server", "add", "north-host"));
    const cookie = await letIn();
    const markup = `<img src=x onerror="alert(1)"></p><script>alert('x')</script>&amp;`;
    const urls = [
      "data:text/html,<script>alert(1)</script>",
      "http://chat.acme.example",
      "https://ana:secret@chat.acme.example",
      `https://chat.acme.example/"><script>`,
      "https://chat.acme.example",
    ];
    await expect(
      tell(
        key,
        telling(
          now,
          urls.map((url, i) =>
            wellOne(`<b>${i}`, now, {
              problems: [
                { kind: "site", text: markup },
                { kind: `restore:${markup}`, text: markup },
              ],
              server: markup,
              url,
              version: markup,
            })
          ),
          { problems: [{ kind: "strange", text: markup }] }
        )
      )
    ).resolves.toBe(204);
    const pages = [
      await page(cookie),
      await page(cookie, "/servers/north-host"),
    ];
    for (const { text } of pages) {
      expect(text).not.toMatch(/<img|<b>|<script>alert|onerror="/u);
      expect(text).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    }
    const links = [
      ...(pages[0]?.text ?? "").matchAll(/href="(?<to>[^"]*)"/gu),
    ].map(({ groups }) => groups?.to);
    expect(
      links.toSorted((one = "", other = "") => one.localeCompare(other))
    ).toStrictEqual([
      "/servers/north-host",
      "https://chat.acme.example/",
      "https://chat.acme.example/%22%3E%3Cscript%3E",
    ]);
  });

  it("every page closes itself to scripts, frames and copies", async () => {
    const cookie = await letIn();
    const pages = await Promise.all([
      page(cookie),
      page(""),
      page(cookie, "/enter"),
    ]);
    for (const { headers } of pages) {
      expect(headers).toMatchObject({
        "cache-control": "no-store",
        "referrer-policy": "same-origin",
        "strict-transport-security": "max-age=31536000",
        "x-content-type-options": "nosniff",
        "x-frame-options": "DENY",
      });
      const policy = String(headers["content-security-policy"]);
      expect(policy).toMatch(
        /^default-src 'none'; style-src 'sha256-[^']+'; script-src 'sha256-[^']+'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'$/u
      );
      expect(policy).not.toContain("unsafe");
    }
  });

  it("lets in its own style and script as they are on the page, or they wouldn't work", async () => {
    const pages = [await page(""), await page(await letIn())];
    const hashes = pages.map(({ headers, text }) => {
      const policy = String(headers["content-security-policy"]);
      return [...text.matchAll(/<(?:style|script)>(?<own>.*?)<\//gsu)].map(
        ({ groups }) =>
          policy.includes(
            `'sha256-${createHash("sha256")
              .update(groups?.own ?? "")
              .digest("base64")}'`
          )
      );
    });
    expect(hashes).toStrictEqual([[true, true], [true]]);
  });

  it("speaks the language of whoever's browser asks", async () => {
    const cookie = await letIn();
    const inThree = await Promise.all(
      ["pt-BR,pt;q=0.9", "tr", "de"].map(
        async (language) =>
          await ask("/", { headers: { "accept-language": language, cookie } })
      )
    );
    expect(
      inThree.map(({ text }) =>
        /<html lang="(?<tag>[^"]+)".*<h1>(?<title>[^<]+)/su.exec(text)?.slice(1)
      )
    ).toStrictEqual([
      ["pt-BR", "Instalações"],
      ["tr-TR", "Kurulumlar"],
      ["en-US", "Installations"],
    ]);
  });
});

describe("whoever runs it", () => {
  it("gives a key and a link with what to do with each", () => {
    expect(command("server", "add", "north-host")).toMatch(
      /^Write these two lines in _alerts\/panel\.env .*\n\nPLIK_PANEL_URL=https:\/\/panel\.example\.com\nPLIK_PANEL_KEY=[\w-]{43}\n$/u
    );
    expect(command("person", "link", "Ana Souza")).toMatch(
      /\n\nhttps:\/\/panel\.example\.com\/enter#[\w-]{43}\n$/u
    );
    expect(command("list")).toBe("Servers: north-host\nPeople: Ana Souza\n");
  });

  it("is told what a command can't do, and nothing changes", () => {
    command("server", "add", "north-host");
    const before = readFileSync(path.join(folder, "access.json"), "utf-8");
    for (const [args, why] of [
      [["server", "add", "north-host"], "already a server"],
      [["server", "add", "North Host"], "small letters"],
      [["server", "key", "south-host"], "no server south-host"],
      [["server", "remove", "south-host"], "no server south-host"],
      [["person", "remove", "Ana"], "no person Ana"],
      [["person", "link", "a\u202Eb"], "up to 60 characters"],
    ] as const) {
      expect(() => command(...args)).toThrow(why);
    }
    for (const args of [
      [],
      ["server"],
      ["server", "add"],
      ["toString", ""],
      ["list", "all"],
    ]) {
      expect(obey(args, settings(), now)).toBeUndefined();
    }
    expect(readFileSync(path.join(folder, "access.json"), "utf-8")).toBe(
      before
    );
  });

  it("two commands at once don't undo each other", () => {
    command("server", "add", "north-host");
    const turn = path.join(folder, "access.json.changing");
    writeFileSync(turn, "");
    expect(() => command("server", "remove", "north-host")).toThrow(
      "Another command is changing who may come in"
    );
    rmSync(turn);
    command("server", "remove", "north-host");
    expect(existsSync(turn)).toBeFalsy();
  });

  it("starts only with an address that no one on the way can read", () => {
    const env = {
      PLIK_PANEL_DATA: folder,
      PLIK_PANEL_URL: "https://panel.example.com",
    };
    expect(settingsOf(env)).toStrictEqual(settings({ port: 7337 }));
    for (const url of [
      "http://127.0.0.1:7340",
      "http://localhost:7340",
      "http://[::1]:7340",
    ]) {
      expect(settingsOf({ ...env, PLIK_PANEL_URL: url }).origin).toBe(url);
    }
    const wrong: [Record<string, string>, string][] = [
      [{ PLIK_PANEL_DATA: "data" }, "PLIK_PANEL_DATA"],
      [{ PLIK_PANEL_PORT: "http" }, "PLIK_PANEL_PORT"],
      [{ PLIK_PANEL_TZ: "Mars" }, "PLIK_PANEL_TZ"],
      ...[
        "",
        "panel.example.com",
        "http://panel.example.com",
        "https://panel.example.com/a",
        "https://a:b@panel.example.com",
      ].map((url): [Record<string, string>, string] => [
        { PLIK_PANEL_URL: url },
        "PLIK_PANEL_URL",
      ]),
    ];
    for (const [more, name] of wrong) {
      expect(() => settingsOf({ ...env, ...more })).toThrow(name);
    }
  });

  it("starting again keeps who is in and how each was, and drops what was cut short", async () => {
    const key = keyIn(command("server", "add", "north-host"));
    const cookie = await letIn();
    await tell(key, telling(now, [wellOne("acme", now, DOWN)]));
    await panel.close();
    const servers = path.join(folder, "servers");
    const [name = ""] = readdirSync(servers);
    writeFileSync(path.join(servers, `${name}.0123456789ab`), "{");
    writeFileSync(path.join(servers, "0000000000000000.json"), "{}");
    mkdirSync(servers, { recursive: true });
    panel = await startPanel(
      settings(),
      (line) => {
        logged.push(line);
      },
      () => now
    );
    expect(readdirSync(servers)).toStrictEqual([name]);
    expect(words(await page(cookie))).toContain("acme Problem");
  });
});
