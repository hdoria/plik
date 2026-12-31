// One person's invite where the installation sends email (docs/adr/0013),
// against a real PostgreSQL: it lets in only whoever proved the address it was
// made for, by whatever way they ask. The pages, the desktop app and an older
// app are test/postgres-invite-code-web.test.ts. They start PostgreSQL in
// Docker, so they run only with POSTGRES_PROOF=1.
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PostgresAdministration } from "../src/core/postgres/administration";
import { EmailOutbox } from "../src/core/postgres/email-outbox";
import { emailSecrets } from "../src/core/postgres/email-secrets";
import type { EmailSecrets } from "../src/core/postgres/email-secrets";
import { EmailSignIn } from "../src/core/postgres/email-sign-in";
import { openInviteById } from "../src/core/postgres/invite-rows";
import { PostgresPeople } from "../src/core/postgres/people";
import { answerServer } from "../src/core/postgres/server-messages";
import { emailText } from "../src/server/sign-in-email";
import { inviteBeside } from "./helpers/older-invites";
import { waitFor } from "./helpers/postgres-page";
import {
  cleanProof,
  defaultRevocations,
  discardRevocations,
  FIXTURE,
  loadProof,
  prepareProof,
  startInstallation,
} from "./helpers/postgres-proof";

const PROOF = process.env.POSTGRES_PROOF === "1";
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const LATE = 60_000;
const OPEN_ELSEWHERE =
  "This link confirms your email before you join. Open it in your browser.";

let pool: Pool;
let root = "";
let admin: PostgresAdministration;
let people: PostgresPeople;
let secrets: EmailSecrets;
let signIn: EmailSignIn;
let outbox: EmailOutbox;
let mails: { code: string; to: string }[] = [];
let refuses = false;
let count = 0;

const address = (): string => `pessoa-${randomUUID().slice(0, 8)}@example.com`;
const someName = (): string => {
  count += 1;
  return `Pessoa Ficticia ${count}`;
};
const network = (): string => {
  count += 1;
  return `198.51.${count % 250}.${Math.floor(count / 250) + 1}`;
};

const invited = async (
  email?: string,
  more: { name?: string; now?: number; role?: "admin" | "member" } = {}
) => {
  const { now, ...rest } = more;
  const who = email === undefined ? {} : { email };
  return await admin.createInvite(
    FIXTURE.owner,
    { role: "member", ...rest, ...who },
    now
  );
};

const emptied = async (): Promise<void> => {
  await pool.query("UPDATE email_outbox SET next_at = 0 WHERE attempts = 0");
  outbox.kick();
  await waitFor("an empty queue", async () => {
    const { rowCount } = await pool.query("SELECT 1 FROM email_outbox");
    return rowCount === 0;
  });
};
const lastCode = (email: string): string =>
  mails.findLast(({ to }) => to === email)?.code ?? "";
const other = (code: string): string =>
  code === "111111" ? "222222" : "111111";

const askBy = async (link: string, flow?: string, email?: string) =>
  await signIn.ask(
    { device: "Chrome · macOS", email, ip: network(), lang: "en", link },
    flow
  );

// Asks by the invite's link, and gives the secret this browser got.
async function ask(link: string, flow?: string): Promise<string> {
  const asked = await askBy(link, flow);
  if (asked.status !== "sent") {
    throw new Error(`asking answered ${asked.status}`);
  }
  await emptied();
  return asked.flow;
}

// As far as the page that asks for their name.
async function proved(link: string, email: string): Promise<string> {
  const flow = await ask(link);
  const used = await signIn.use(flow, lastCode(email), "x");
  if (used.status !== "join" || used.flow === undefined) {
    throw new Error(`the code answered ${used.status}`);
  }
  return used.flow;
}

const say = async (flow: string, name: string) => {
  const { shown } = await signIn.invite(flow);
  return await signIn.join(flow, name, { label: "x", lang: "en", shown });
};

const rowsOf = async (sql: string, ...values: unknown[]) => {
  const { rows } = await pool.query<Record<string, unknown>>(sql, values);
  return rows;
};
// Everything someone who came in would have written.
const written = async () =>
  await rowsOf(
    `SELECT (SELECT count(*) FROM people)::int AS people,
      (SELECT count(*) FROM person_keys)::int AS keys,
      (SELECT count(*) FROM person_emails)::int AS emails,
      (SELECT count(*) FROM invites WHERE used_at IS NOT NULL)::int AS used`
  );
const isOpen = async (id: string): Promise<boolean> => {
  const found = await rowsOf(
    "SELECT 1 FROM invites WHERE hash = $1 AND used_at IS NULL AND revoked_at IS NULL",
    id
  );
  return found.length === 1;
};

type Made = Awaited<ReturnType<typeof invited>>;

// What may happen to an invite while someone reads its page.
const ENDS: Record<string, (made: Made, email: string) => Promise<unknown>> = {
  cancelled: async ({ id }) => {
    await admin.revokeInvite(FIXTURE.owner, id);
  },
  expired: async ({ id }) =>
    await pool.query("UPDATE invites SET expires_at = 1 WHERE hash = $1", [id]),
  renewed: async ({ id }) => await admin.renewInvite(FIXTURE.owner, id),
  used: async ({ code }, email) => {
    const flow = await proved(code, email);
    await expect(say(flow, someName())).resolves.toHaveProperty("key");
  },
};

describe.skipIf(!PROOF)("one person's invite, where email is sent", () => {
  beforeAll(async () => {
    root = path.join(mkdtempSync(path.join(tmpdir(), "pg-inv-code-")), "proof");
    mkdirSync(root);
    await prepareProof(root);
    const [alpha] = loadProof(root);
    if (!alpha) {
      throw new Error("no installation to test on");
    }
    pool = await startInstallation(alpha);
    admin = new PostgresAdministration(pool);
    people = new PostgresPeople(pool, { emailCodes: true });
    secrets = emailSecrets(randomBytes(32), alpha.identity.id);
    outbox = new EmailOutbox(pool, {
      log: () => {
        count += 1;
      },
      mailer: {
        close: () => {
          mails = [];
        },
        send: async ({ text, to }) => {
          await Promise.resolve();
          if (refuses) {
            throw new Error("no server");
          }
          mails.push({ code: /^\d{6}$/mu.exec(text)?.[0] ?? "", to });
        },
      },
      secrets,
      told: () => {
        count += 1;
      },
      write: emailText,
    });
    const kick = (): void => {
      outbox.kick();
    };
    signIn = new EmailSignIn(pool, { kick, people, secrets });
  }, 300_000);

  afterAll(async () => {
    await outbox?.stop();
    await pool?.end();
    if (existsSync(path.join(root, "proof.json"))) {
      await cleanProof(root);
    }
    discardRevocations(defaultRevocations(root));
  }, 120_000);

  it(
    "lets nobody in with its link alone, and stays good",
    async () => {
      const { code, id } = await invited(address());
      const before = await written();
      await expect(
        people.join(code, someName(), Date.now(), { lang: "en" })
      ).resolves.toStrictEqual({ error: OPEN_ELSEWHERE });
      // Without a name too: what is missing first is the code.
      const asked = { code, id: "1", lang: "en", name: "", type: "join" };
      await expect(answerServer(people, asked)).resolves.toMatchObject({
        data: { error: OPEN_ELSEWHERE },
      });
      await expect(written()).resolves.toStrictEqual(before);
      await expect(isOpen(id)).resolves.toBeTruthy();
    },
    LATE
  );

  it(
    "goes on with the link alone when it names no address, or no email is sent",
    async () => {
      const open = await invited();
      await expect(people.inviteInfo(open.code)).resolves.not.toHaveProperty(
        "codeTo"
      );
      await expect(people.join(open.code, someName())).resolves.toHaveProperty(
        "key"
      );
      const quiet = new PostgresPeople(pool);
      const { code } = await invited(address());
      await expect(quiet.inviteInfo(code)).resolves.not.toHaveProperty(
        "codeTo"
      );
      await expect(quiet.join(code, someName())).resolves.toHaveProperty("key");
    },
    LATE
  );

  it(
    "says where the code goes without the whole address, and sends it nowhere else",
    async () => {
      const email = address();
      const { code } = await invited(email);
      const info = await people.inviteInfo(code);
      expect(info.codeTo).toBe("p•••@example.com");
      const typed = address();
      const asked = await askBy(code, undefined, typed);
      await emptied();
      expect(lastCode(typed)).toBe("");
      expect(lastCode(email)).toMatch(/^\d{6}$/u);
      const flow = asked.status === "sent" ? asked.flow : "";
      const waiting = await signIn.flow(flow);
      expect(waiting).toMatchObject({ email: "p•••@example.com", own: true });
      const early = await askBy(code, flow);
      expect(early.status).toBe("early");
      expect(JSON.stringify([info, asked, waiting, early])).not.toContain(
        email
      );
    },
    LATE
  );

  it(
    "brings them in with the address confirmed, and ends its other invites",
    async () => {
      const email = address();
      const name = someName();
      const { code, id } = await invited(email, { name });
      // A newer one, for another role: the link is still the one they opened.
      const newer = await inviteBeside({ admin, pool }, FIXTURE.owner, {
        email,
        role: "admin",
      });
      const flow = await proved(code, email);
      const { info } = await signIn.invite(flow);
      expect(info).toMatchObject({ name, role: "member" });
      const joined = await say(flow, name);
      const key = "key" in joined ? joined.key : "";
      const person = await people.authenticate(key);
      expect(person).toMatchObject({ name, role: "member" });
      await expect(
        rowsOf(
          "SELECT email FROM person_emails WHERE person_id = $1",
          person?.id
        )
      ).resolves.toStrictEqual([{ email }]);
      await expect(isOpen(id)).resolves.toBeFalsy();
      await expect(isOpen(newer.id)).resolves.toBeFalsy();
    },
    LATE
  );

  it(
    "takes only its own address, whatever other was proved",
    async () => {
      const { code, id } = await invited(address());
      const before = await written();
      const joined = await people.accept(
        async (c) => {
          const invite = await openInviteById(c, id, Date.now(), true);
          return invite ? { email: address(), invite } : null;
        },
        someName(),
        Date.now(),
        { label: "x", lang: "en" }
      );
      expect(joined).toStrictEqual({ error: OPEN_ELSEWHERE });
      await expect(written()).resolves.toStrictEqual(before);
      await expect(isOpen(id)).resolves.toBeTruthy();
      await expect(people.inviteInfo(code)).resolves.toHaveProperty("codeTo");
    },
    LATE
  );

  it(
    "gives each network so many codes by one invite, apart from the address",
    async () => {
      const email = address();
      const { code } = await invited(email);
      const ip = network();
      const byInvite = async (from = ip) => {
        const asked = await signIn.ask(
          { device: "x", email: undefined, ip: from, lang: "en", link: code },
          undefined
        );
        return asked.status;
      };
      const typed = async (to: string) => {
        const asked = await signIn.ask(
          { device: "x", email: to, ip, lang: "en" },
          undefined
        );
        return asked.status;
      };
      for (let n = 0; n < 5; n += 1) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one after another
        await expect(byInvite()).resolves.toBe("sent");
      }
      await expect(byInvite()).resolves.toBe("limited");
      await expect(byInvite(network())).resolves.toBe("sent");
      // What the invite spent says nothing of whom it is for.
      const [theirs, nobodys] = [email, address()];
      for (let n = 0; n < 5; n += 1) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one after another
        await expect(typed(theirs)).resolves.toBe("sent");
        // oxlint-disable-next-line eslint/no-await-in-loop -- one after another
        await expect(typed(nobodys)).resolves.toBe("sent");
      }
      await expect(typed(theirs)).resolves.toBe("limited");
      await expect(typed(nobodys)).resolves.toBe("limited");
    },
    LATE
  );

  it(
    "gives an address no more codes in an hour by its invite and without it",
    async () => {
      const email = address();
      const { code } = await invited(email);
      const answers: string[] = [];
      for (let n = 0; n < 31; n += 1) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one after another
        const asked = await signIn.ask(
          {
            device: "x",
            email,
            ip: network(),
            lang: "en",
            link: n % 2 === 0 ? code : undefined,
          },
          undefined
        );
        answers.push(asked.status);
      }
      expect(answers.indexOf("limited")).toBe(30);
    },
    LATE
  );

  it(
    "counts wrong codes, ends with the last, and takes none that is late",
    async () => {
      const email = address();
      const { code, id } = await invited(email);
      const before = await written();
      const flow = await ask(code);
      const wrong = other(lastCode(email));
      for (const left of [4, 3, 2, 1, 0]) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
        await expect(signIn.use(flow, wrong, "x")).resolves.toStrictEqual({
          left,
          status: "wrong",
        });
      }
      await expect(
        signIn.use(flow, lastCode(email), "x")
      ).resolves.toStrictEqual({ status: "gone" });
      const again = await ask(code);
      await expect(
        signIn.use(again, lastCode(email), "x", Date.now() + 11 * MINUTE)
      ).resolves.toStrictEqual({ status: "gone" });
      await expect(written()).resolves.toStrictEqual(before);
      await expect(isOpen(id)).resolves.toBeTruthy();
    },
    LATE
  );

  it.each(Object.keys(ENDS))(
    "writes nothing once it was %s, whatever step they are at",
    async (how) => {
      const end = ENDS[how];
      const email = address();
      const made = await invited(email);
      const flow = await ask(made.code);
      const digits = lastCode(email);
      const ready = await proved(made.code, email);
      const { shown } = await signIn.invite(ready);
      await end?.(made, email);
      // Whoever used it is here now: their own code signs them in, as anywhere.
      const before = await written();
      await expect(askBy(made.code)).resolves.toStrictEqual({
        status: "closed",
      });
      await expect(signIn.invite(ready)).resolves.toStrictEqual({ info: {} });
      const said = await signIn.join(ready, someName(), {
        label: "x",
        lang: "en",
        shown,
      });
      expect(said).toHaveProperty("error");
      expect("closed" in said).toBe(how !== "used");
      await expect(written()).resolves.toStrictEqual(before);
      const used = await signIn.use(flow, digits, "x");
      expect(used.status).toBe(how === "used" ? "in" : "closed");
    },
    LATE
  );

  it(
    "makes one person of the same yes sent twice at once",
    async () => {
      const email = address();
      const { code } = await invited(email);
      const flow = await proved(code, email);
      const { shown } = await signIn.invite(flow);
      const name = someName();
      const yes = async () =>
        await signIn.join(flow, name, { label: "x", lang: "en", shown });
      const both = await Promise.all([yes(), yes()]);
      const keys = both.map((x) => ("key" in x ? x.key : ""));
      expect(keys[0]).toMatch(/^p_/u);
      expect(keys[1]).toBe(keys[0]);
      await expect(
        rowsOf("SELECT 1 FROM people WHERE name = $1", name)
      ).resolves.toHaveLength(1);
    },
    LATE
  );

  it(
    "takes the invite's yes and its cancelling one at a time",
    async () => {
      const email = address();
      const made = await invited(email);
      const flow = await proved(made.code, email);
      const name = someName();
      const [joined] = await Promise.allSettled([
        say(flow, name),
        admin.revokeInvite(FIXTURE.owner, made.id),
      ]);
      const isIn = joined.status === "fulfilled" && "key" in joined.value;
      const [row] = await rowsOf(
        "SELECT used_at IS NOT NULL AS used, revoked_at IS NOT NULL AS revoked FROM invites WHERE hash = $1",
        made.id
      );
      expect(row).toStrictEqual({ revoked: !isIn, used: isIn });
      await expect(
        rowsOf("SELECT 1 FROM people WHERE name = $1", name)
      ).resolves.toHaveLength(isIn ? 1 : 0);
    },
    LATE
  );

  it(
    "keeps the request to the invite it was made from",
    async () => {
      const email = address();
      const first = await invited(email);
      const second = await invited(address());
      const flow = await ask(first.code);
      const moved = flow.replace(first.id, second.id);
      expect(moved).not.toBe(flow);
      const secret = flow.slice(0, 43);
      for (const forged of [moved, secret]) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
        await expect(signIn.flow(forged)).resolves.toBeUndefined();
      }
      // Asked for by typing the same address: another request, and not an answer
      // that says the guess was right.
      const typed = await signIn.ask(
        { device: "x", email, ip: network(), lang: "en" },
        flow
      );
      expect(typed.status).toBe("sent");
      await emptied();
    },
    LATE
  );

  it(
    "stays good while its code doesn't go, which goes later",
    async () => {
      refuses = true;
      const email = address();
      const { code, id } = await invited(email);
      const asked = await askBy(code);
      expect(asked.status).toBe("sent");
      // While it is being sent it is put off for a minute, and for 10 s once it
      // failed: before that, the time set below could still be written over.
      await waitFor("a try that failed", async () => {
        const rows = await rowsOf(
          "SELECT 1 FROM email_outbox WHERE email = $1 AND attempts > 0 AND next_at < $2",
          email,
          Date.now() + 30_000
        );
        return rows.length === 1;
      });
      await expect(isOpen(id)).resolves.toBeTruthy();
      refuses = false;
      await pool.query("UPDATE email_outbox SET next_at = 0");
      outbox.kick();
      await waitFor("the code", () => lastCode(email) !== "");
      const flow = asked.status === "sent" ? asked.flow : "";
      const used = await signIn.use(flow, lastCode(email), "x");
      expect(used.status).toBe("join");
    },
    LATE
  );

  it(
    "still waits for whoever signs in by email, without the link",
    async () => {
      const email = address();
      await invited(email, { now: Date.now() - DAY });
      const asked = await signIn.ask(
        { device: "x", email, ip: network(), lang: "en" },
        undefined
      );
      await emptied();
      const flow = asked.status === "sent" ? asked.flow : "";
      const used = await signIn.use(flow, lastCode(email), "x");
      const next = used.status === "join" ? (used.flow ?? "") : "";
      await expect(say(next, someName())).resolves.toHaveProperty("key");
    },
    LATE
  );
});
