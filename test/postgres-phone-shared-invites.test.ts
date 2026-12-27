// The link for several people (docs/adr/0020) as the Android app does it: the
// owner makes it and turns it off with the app's own Store and desk, and people
// come in by it with the desk of an invite, against the built server and a real
// PostgreSQL. The iPhone's desks ask for the same. An SMTP server on 127.0.0.1
// takes the codes. Needs `npm run build` and Docker: runs only with
// POSTGRES_PROOF=1.
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { PostgresPeople } from "../src/core/postgres/people";
import { builtServer, builtServerReady } from "./helpers/built-server";
import type { BuiltServer } from "./helpers/built-server";
import { fakeSmtp } from "./helpers/fake-smtp";
import type { FakeSmtp } from "./helpers/fake-smtp";
import { withoutFirstSetup } from "./helpers/first-setup";
import { phoneApp } from "./helpers/phone-app";
import type {
  PhoneApp,
  PhoneJoinDesk,
  PhoneJoinDoor,
  PhoneSharedInvite,
  PhoneSharedInviteDesk,
  PhoneStore,
} from "./helpers/phone-app";

const SOON = { interval: 50, timeout: 20_000 };
const LATE = 120_000;
const HERE = { agents: [], channels: [], teams: [] };

const linkOf = (desk: PhoneSharedInviteDesk): PhoneSharedInvite => {
  const link = desk.state?.link ?? null;
  if (link === null) {
    throw new Error("the phone shows no link");
  }
  return link;
};

describe.skipIf(!builtServerReady)("the link for several people", () => {
  let app: PhoneApp;
  let server: BuiltServer;
  let smtp: FakeSmtp;
  let ana: PhoneStore;
  let rights: object;
  // The links the owner made here, the last one last.
  const links: string[] = [];
  // The key each person came in with.
  const keys = new Map<string, string>();
  const phones: PhoneStore[] = [];

  const phone = async (key: string): Promise<PhoneStore> => {
    const store = new app.Store(
      { id: randomUUID(), origin: server.url, pin: null },
      key
    );
    phones.push(store);
    store.start();
    await vi.waitFor(() => {
      expect(store.phase).toBe("live");
    }, SOON);
    return store;
  };

  /** A desk of the owner's phone, which read what there is. `after` runs once the server answered. */
  const deskOf = async (
    after: (method: string) => void = () => {}
  ): Promise<PhoneSharedInviteDesk> => {
    const desk = new app.SharedInviteDesk(
      {
        request: async (method, params) => {
          const answer = await ana.request(method, params);
          after(method);
          return answer;
        },
      },
      server.url
    );
    desk.follow(rights);
    await desk.read();
    return desk;
  };

  const make = async (
    desk: PhoneSharedInviteDesk,
    seen: PhoneSharedInvite | null = desk.state?.link ?? null
  ): Promise<string | null> => {
    const draft = new app.InviteDraft({});
    const made = await desk.make(draft, rights, rights, HERE, seen);
    if (made !== null) {
      links.push(made.link);
    }
    return made?.link ?? null;
  };

  /** The last link, opened on someone's phone. */
  const opened = async (
    through: (door: PhoneJoinDoor) => PhoneJoinDoor = (door) => door
  ): Promise<PhoneJoinDesk> => {
    const pairing = app.Pairing.parse(links.at(-1) ?? "");
    const who = { device: "Pixel", lang: () => "pt" };
    const desk = new app.JoinDesk(
      through(app.serverJoinDoor(server.url, pairing?.invite ?? "", who))
    );
    await desk.open();
    return desk;
  };

  /** Their address said, and the code sent to it. */
  const codeFor = async (
    desk: PhoneJoinDesk,
    email: string
  ): Promise<string> => {
    const before = smtp.mails.length;
    await desk.sendCode(email);
    expect([desk.step, desk.problem]).toStrictEqual(["code", null]);
    return await vi.waitFor(() => {
      const mail = smtp.mails.slice(before).find(({ to }) => to === email);
      if (mail?.code === undefined) {
        throw new Error(`no code to ${email}`);
      }
      return mail.code;
    }, SOON);
  };

  const people = async (): Promise<{ name: string; role: string }[]> => {
    const { rows } = await server.admin.query<{ name: string; role: string }>(
      "SELECT name, role FROM people WHERE active ORDER BY created_at, name"
    );
    return rows;
  };

  beforeAll(async () => {
    app = await phoneApp();
    smtp = await fakeSmtp();
    server = await builtServer("Pomar");
    server.command("owner", "Ana Prado");
    await withoutFirstSetup(server.admin);
    await server.start({
      TUCANO_SMTP_FROM: "popos@example.com",
      TUCANO_SMTP_HOST: "127.0.0.1",
      TUCANO_SMTP_PORT: String(smtp.port),
      TUCANO_SMTP_SECURITY: "none",
      TUCANO_URL: "https://popos.example.com/",
    });
    const { rows } = await server.admin.query<{ id: string }>(
      "SELECT id FROM people WHERE role = 'owner'"
    );
    const key = await new PostgresPeople(server.admin).deviceKey(
      rows[0]?.id ?? "",
      "phone"
    );
    ana = await phone(key?.key ?? "");
    rights = app.InviteRights.decode(await ana.request("myAccess", {}));
  }, 300_000);

  afterAll(async () => {
    for (const store of phones) {
      store.stop();
    }
    await server?.clean();
    await smtp?.close();
  }, LATE);

  it(
    "is made on the phone, and lets two people in as members",
    async () => {
      const desk = await deskOf();
      expect(desk.state).toMatchObject({ available: true, link: null });
      await expect(make(desk)).resolves.toContain(`${server.url}/?invite=`);

      for (const [name, email] of [
        ["Bia Lima", "bia@example.com"],
        ["Caio Reis", "caio@example.com"],
      ] as const) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one comes in after the other
        const joining = await opened();
        expect(joining.step).toBe("email");
        expect(joining.invited).toMatchObject({ by: "Ana Prado" });
        // oxlint-disable-next-line eslint/no-await-in-loop -- one comes in after the other
        const code = await codeFor(joining, email);
        const wrong = code === "000000" ? "111111" : "000000";
        // oxlint-disable-next-line eslint/no-await-in-loop -- one comes in after the other
        await expect(joining.enter(wrong)).resolves.toBeNull();
        expect(joining.problem).toMatchObject({ kind: "wrong" });
        // oxlint-disable-next-line eslint/no-await-in-loop -- one comes in after the other
        await expect(joining.enter(code)).resolves.toBeNull();
        expect([joining.step, joining.problem]).toStrictEqual(["name", null]);
        // oxlint-disable-next-line eslint/no-await-in-loop -- one comes in after the other
        const came = await joining.join(name);
        expect(came?.joined).toBeTruthy();
        keys.set(name, came?.key ?? "");
      }
      await expect(people()).resolves.toStrictEqual([
        { name: "Ana Prado", role: "owner" },
        { name: "Bia Lima", role: "member" },
        { name: "Caio Reis", role: "member" },
      ]);
      // The keys are theirs, and the owner's phone says how many came.
      const bia = await phone(keys.get("Bia Lima") ?? "");
      expect(bia.me?.name).toBe("Bia Lima");
      await desk.read();
      expect(linkOf(desk)).toMatchObject({ joined: 2, status: "open" });
    },
    LATE
  );

  it("opens in the app by the button on its page", async () => {
    const code = new URL(links.at(-1) ?? "").searchParams.get("invite");
    const page = await fetch(links.at(-1) ?? "", {
      headers: { accept: "text/html" },
      signal: AbortSignal.timeout(10_000),
    });
    const [, button = ""] =
      /href="(?<link>popos:[^"]+)"/u.exec(await page.text()) ?? [];
    expect(app.Pairing.parse(button.replaceAll("&amp;", "&"))).toMatchObject({
      invite: code,
      origin: "https://popos.example.com",
    });
  });

  it(
    "opens the account of who already has one, with no name asked",
    async () => {
      const joining = await opened();
      const code = await codeFor(joining, "bia@example.com");
      const came = await joining.enter(code);
      expect(came?.joined).toBeFalsy();
      expect(came?.key).toMatch(/\S{16,}/u);
      await expect(people()).resolves.toHaveLength(3);
      const desk = await deskOf();
      expect(linkOf(desk).joined).toBe(2);
    },
    LATE
  );

  it(
    "another made elsewhere is shown before this phone replaces it",
    async () => {
      const here = await deskOf();
      const there = await deskOf();
      await make(there);
      const before = linkOf(here).id;
      await expect(make(here)).rejects.toMatchObject({ code: "changed" });
      const now = linkOf(here).id;
      expect(now).not.toBe(before);
      await expect(make(here)).resolves.not.toBeNull();
      await there.read();
      expect(linkOf(there).id).not.toBe(now);
    },
    LATE
  );

  it(
    "an answer lost on the way is told as a doubt, and the link is there",
    async () => {
      const desk = await deskOf((method) => {
        if (method === "createSharedInvite") {
          throw Object.assign(new Error("the line fell"), { offline: true });
        }
      });
      const before = linkOf(desk).id;
      await expect(make(desk)).resolves.toBeNull();
      expect(desk).toMatchObject({ lost: false, unsure: true });
      expect(linkOf(desk).id).not.toBe(before);
      await make(await deskOf());
    },
    LATE
  );

  it(
    "turned off on the phone, it stops even for who was about to say yes",
    async () => {
      const joining = await opened();
      const code = await codeFor(joining, "duda@example.com");
      await joining.enter(code);
      expect(joining.step).toBe("name");
      // The server turns it off, and its answer is lost.
      const desk = await deskOf((method) => {
        if (method === "closeSharedInvite") {
          throw Object.assign(new Error("lost"), { offline: true });
        }
      });
      const other = await deskOf();
      const link = linkOf(desk);
      await expect(desk.turnOff(link)).resolves.toBe("done");
      expect(desk.state).toMatchObject({ ended: null, link: null });
      // Another phone that still shows it: it is off all the same.
      await other.turnOff(link);
      expect(other.state?.link).toBeNull();

      await expect(joining.join("Duda Reis")).resolves.toBeNull();
      expect(joining.problem).toMatchObject({ kind: "said" });
      await expect(people()).resolves.toHaveLength(3);
      const late = await opened();
      expect(late.step).toBe("stopped");
    },
    LATE
  );

  it(
    "turned off after someone's last answer was lost, it doesn't keep them out",
    async () => {
      const desk = await deskOf();
      await make(desk);
      const joining = await opened((door) => ({
        ...door,
        join: async (...yes) => {
          await door.join(...yes);
          return { status: "unreachable" };
        },
      }));
      const first = await codeFor(joining, "elis@example.com");
      await joining.enter(first);
      await expect(joining.join("Elis Nunes")).resolves.toBeNull();
      expect([joining.step, joining.problem]).toStrictEqual([
        "name",
        { kind: "no-answer" },
      ]);
      await expect(people()).resolves.toHaveLength(4);
      await desk.read();
      await desk.turnOff(linkOf(desk));

      joining.change();
      const again = await codeFor(joining, "elis@example.com");
      const came = await joining.enter(again);
      expect(came?.joined).toBeFalsy();
      const elis = await phone(came?.key ?? "");
      expect(elis.me?.name).toBe("Elis Nunes");
      await expect(people()).resolves.toHaveLength(4);
    },
    LATE
  );

  it(
    "is nothing a member's phone knows of",
    async () => {
      const bia = await phone(keys.get("Bia Lima") ?? "");
      const theirs = app.InviteRights.decode(await bia.request("myAccess", {}));
      const asked: string[] = [];
      const desk = new app.SharedInviteDesk(
        {
          request: async (method, params) => {
            asked.push(method);
            return await bia.request(method, params);
          },
        },
        server.url
      );
      desk.follow(theirs);
      await desk.read();
      expect(asked).toStrictEqual([]);
      await expect(bia.request("sharedInvite", {})).rejects.toMatchObject({
        offline: false,
      });
    },
    LATE
  );

  it("left no code in what the server printed", () => {
    const printed = server.log();
    for (const link of links) {
      const code = new URL(link).searchParams.get("invite") ?? "";
      expect(code).toMatch(/^[\w-]{16,}$/u);
      expect(printed).not.toContain(code);
    }
    for (const { code } of smtp.mails) {
      expect(printed).not.toMatch(new RegExp(`\\b${code}\\b`, "u"));
    }
  });
});
