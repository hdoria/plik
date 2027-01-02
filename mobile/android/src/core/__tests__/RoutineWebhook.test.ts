import { describe, expect, test } from "vitest";

import { type JSON as Json, Routine } from "../Models";
import { RoutineWebhookDesk } from "../RoutineWebhook";
import { Event } from "../Wire";

interface Call {
  answer: (answer: Json) => void;
  lose: (offline?: boolean, code?: string) => void;
  method: string;
  params: Record<string, Json>;
}

class Server {
  readonly calls: Call[] = [];
  isLive = true;
  servesRoutineWebhook = true;

  request(method: string, params: Record<string, Json>): Promise<Json | null> {
    return new Promise((resolve, reject) => {
      this.calls.push({
        answer: resolve,
        lose: (offline = true, code?: string) => {
          reject(Object.assign(new Error("private"), { code, offline }));
        },
        method,
        params,
      });
    });
  }
}

const routine = Routine.decode({
  agentId: "cedar",
  conversationId: "garden",
  id: "weekly",
  scope: "channel",
});
const hook = (id: string) => ({
  id,
  repository: "team/project",
  url: `https://test.example/hooks/${id}`,
});
const deliveries = [
  { at: 123, execution: "done", id: "delivery", status: "accepted" },
];
const view = (id?: string) => ({
  deliveries,
  ...(id ? { hook: hook(id) } : {}),
  manageable: true,
});

async function opened(id?: string) {
  const server = new Server();
  const desk = new RoutineWebhookDesk(server, routine);
  const read = desk.load();
  server.calls[0]?.answer(view(id));
  await read;
  return { desk, server };
}

function target(desk: RoutineWebhookDesk, id = "1") {
  return desk.editTarget(id)!;
}

describe("GitHub webhook on Android", () => {
  test("leaves older servers alone", async () => {
    const server = new Server();
    server.servesRoutineWebhook = false;
    const desk = new RoutineWebhookDesk(server, routine);
    await desk.load();
    expect(server.calls).toEqual([]);
    expect(desk.view).toBeNull();
  });

  test("sets up, rotates and disables the hook using its current generation", async () => {
    const { desk, server } = await opened();
    expect(desk.view?.deliveries).toEqual(deliveries);
    const first = desk.configure(" team/project ");
    expect(server.calls[1]).toMatchObject({
      method: "configureRoutineWebhook",
      params: { id: "weekly", repository: "team/project" },
    });
    expect(server.calls[1]?.params).not.toHaveProperty("expected");
    server.calls[1]?.answer({ secret: "first", view: view("1") });
    await first;
    expect(desk.secret).toBe("first");
    expect(desk.view?.hook).toEqual(hook("1"));
    expect(JSON.stringify(desk)).not.toContain('"first"');

    const rotate = desk.configure("team/project", target(desk));
    expect(desk.secret).toBeNull();
    expect(server.calls[2]).toMatchObject({
      params: { expected: "1", id: "weekly", repository: "team/project" },
    });
    server.calls[2]?.answer({ secret: "second", view: view("2") });
    await rotate;
    expect(desk.secret).toBe("second");
    expect(desk.view?.hook).toEqual(hook("2"));

    const disable = desk.disable(target(desk, "2"));
    expect(server.calls[3]).toMatchObject({
      method: "removeRoutineWebhook",
      params: { expected: "2", id: "weekly" },
    });
    server.calls[3]?.answer(view());
    await disable;
    expect(desk.view?.hook).toBeNull();
    expect(desk.secret).toBeNull();
  });

  test("does not send an invalid repository or allow a read-only viewer to configure", async () => {
    const { desk, server } = await opened();
    await desk.configure("https://github.com/team/project");
    expect(server.calls).toHaveLength(1);
    const read = desk.load();
    server.calls[1]?.answer({ ...view(), manageable: false });
    await read;
    await desk.configure("team/project");
    expect(server.calls).toHaveLength(2);
  });

  test("keeps credentials out of a read-only view even if they arrive from the server", async () => {
    const { desk, server } = await opened("1");
    const read = desk.load();
    server.calls[1]?.answer({ ...view("1"), manageable: false });
    await read;
    expect(desk.view?.hook).toBeNull();
    expect(desk.view?.deliveries).toEqual(deliveries);
  });

  test.each([
    { code: undefined, offline: true },
    { code: "failed", offline: false },
  ])(
    "reads after a lost answer before telling the operator and never resends the rotation ($offline, $code)",
    async ({ code, offline }) => {
      const { desk, server } = await opened("1");
      const rotate = desk.configure("team/project", target(desk));
      server.calls[1]?.lose(offline, code);
      await Promise.resolve();
      expect(desk.problem).toBeNull();
      expect(server.calls[2]).toMatchObject({
        method: "routineWebhook",
        params: { id: "weekly" },
      });
      server.calls[2]?.answer(view("2"));
      await rotate;
      expect(desk.problem).toBe("unconfirmed");
      expect(desk.view?.hook?.id).toBe("2");
      expect(desk.secret).toBeNull();
      expect(server.calls).toHaveLength(3);
    }
  );

  test("shows a refusal separately and respects access withdrawn during its reread", async () => {
    const { desk, server } = await opened("1");
    const rotate = desk.configure("team/project", target(desk));
    server.calls[1]?.lose(false, "forbidden");
    await Promise.resolve();
    server.calls[2]?.lose(false, "forbidden");
    await rotate;
    expect(desk.problem).toBe("refused");
    expect(desk.view).toBeNull();
    expect(desk.secret).toBeNull();
  });

  test.each([
    { answer: view("1"), reason: "hook remains", remove: true },
    {
      answer: { ...view(), manageable: false },
      reason: "removal is not manageable",
      remove: true,
    },
    {
      answer: { secret: "", view: view("2") },
      reason: "configuration has no secret",
      remove: false,
    },
  ])(
    "rereads an inconsistent acknowledgement when $reason",
    async ({ answer, remove }) => {
      const { desk, server } = await opened("1");
      const edit = target(desk);
      const change = remove
        ? desk.disable(edit)
        : desk.configure("team/project", edit);
      server.calls[1]?.answer(answer);
      await Promise.resolve();
      expect(server.calls[2]?.method).toBe("routineWebhook");
      await desk.configure("team/project", edit);
      expect(server.calls).toHaveLength(3);
      server.calls[2]?.answer(view());
      await change;
      expect(desk.problem).toBe("unconfirmed");
      expect(desk.view?.hook).toBeNull();
      expect(desk.secret).toBeNull();
    }
  );

  test("clears the screen and ignores a new secret after an access change", async () => {
    const { desk, server } = await opened("1");
    const rotate = desk.configure("team/project", target(desk));
    desk.heard({ former: [], kind: "people", people: [] }, null);
    expect(desk.view).toBeNull();
    server.calls[1]?.answer({ secret: "gone", view: view("2") });
    await rotate;
    server.calls[2]?.answer({ deliveries: [], manageable: false });
    await Promise.resolve();
    expect(desk.secret).toBeNull();
    await Promise.resolve();
    expect(desk.view?.manageable).toBe(false);
  });

  test("drops data and late answers when the sheet closes or the store forgets the session", async () => {
    const { desk, server } = await opened("1");
    const rotate = desk.configure("team/project", target(desk));
    desk.forget();
    expect(desk.view).toBeNull();
    server.calls[1]?.answer({ secret: "gone", view: view("2") });
    await rotate;
    expect(desk.secret).toBeNull();
    expect(desk.view).toBeNull();
    expect(server.calls).toHaveLength(2);
  });

  test("does not rotate or disable with a confirmation for an older hook", async () => {
    const { desk, server } = await opened("1");
    const stale = target(desk);
    const refreshed = desk.load();
    server.calls[1]?.answer(view("2"));
    await refreshed;
    await desk.configure("team/project", stale);
    await desk.disable(stale);
    expect(server.calls).toHaveLength(2);
  });

  test.each(["rotate", "disable"])(
    "rejects a %s confirmation from the previous access scope even when the hook id matches",
    async (action) => {
      const { desk, server } = await opened("1");
      const stale = target(desk);
      desk.follow(
        Routine.decode({
          agentId: "cedar",
          conversationId: "porch",
          id: "weekly",
          scope: "channel",
        })
      );
      const read = desk.load();
      server.calls[1]?.answer(view("1"));
      await read;
      expect(desk.view?.hook?.id).toBe("1");

      const confirm = () =>
        action === "rotate"
          ? desk.configure("team/project", stale)
          : desk.disable(stale);
      const edit = confirm();
      expect(server.calls).toHaveLength(2);
      await edit;

      const refresh = desk.load();
      const queued = confirm();
      server.calls[2]?.answer(view("1"));
      await refresh;
      expect(server.calls).toHaveLength(3);
      await queued;
    }
  );

  test.each(["configureRoutineWebhook", "removeRoutineWebhook"])(
    "sends a confirmed %s once after a background read of the same hook",
    async (method) => {
      const { desk, server } = await opened("1");
      const confirmed = target(desk);
      const read = desk.load();
      const edit =
        method === "configureRoutineWebhook"
          ? desk.configure("team/project", confirmed)
          : desk.disable(confirmed);
      await desk.configure("team/duplicate", confirmed);
      expect(server.calls).toHaveLength(2);

      server.calls[1]?.answer(view("1"));
      await read;
      expect(server.calls[2]).toMatchObject({
        method,
        params: {
          ...(method === "configureRoutineWebhook"
            ? { repository: "team/project" }
            : {}),
          expected: "1",
          id: "weekly",
        },
      });
      await desk.disable(confirmed);
      server.calls[2]?.answer(
        method === "configureRoutineWebhook"
          ? { secret: "issued", view: view("2") }
          : view()
      );
      await edit;
      expect(desk.problem).toBeNull();
      expect(server.calls).toHaveLength(3);
    }
  );

  test("waits for a webhook hint that arrives as the background read finishes", async () => {
    const { desk, server } = await opened("1");
    const confirmed = target(desk);
    const read = desk.load();
    const edit = desk.disable(confirmed);
    server.calls[1]?.answer(view("1"));
    queueMicrotask(() =>
      desk.heard(Event.decode({ type: "routines_changed" })!, null)
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(server.calls[2]?.method).toBe("routineWebhook");

    server.calls[2]?.answer(view("2"));
    await Promise.all([read, edit]);
    expect(desk.problem).toBe("refused");
    expect(server.calls).toHaveLength(3);
  });

  test("waits for a webhook hint to confirm a still-open dialog's hook", async () => {
    const { desk, server } = await opened("1");
    const confirmed = target(desk);
    desk.heard(Event.decode({ type: "routines_changed" })!, null);
    expect(desk.view?.manageable).toBe(false);
    const edit = desk.disable(confirmed);
    expect(server.calls).toHaveLength(2);

    server.calls[1]?.answer(view("1"));
    await Promise.resolve();
    await Promise.resolve();
    expect(server.calls[2]).toMatchObject({
      method: "removeRoutineWebhook",
      params: { expected: "1", id: "weekly" },
    });
    server.calls[2]?.answer(view());
    await edit;
    expect(desk.view?.hook).toBeNull();
  });

  test.each([
    { answer: view("2"), problem: "refused" },
    { answer: { ...view("1"), manageable: false }, problem: null },
    { answer: null, problem: "read" },
  ])(
    "drops the confirmation after a read with notice $problem",
    async ({ answer, problem }) => {
      const { desk, server } = await opened("1");
      const confirmed = target(desk);
      const read = desk.load();
      const edit = desk.disable(confirmed);
      if (answer) {
        server.calls[1]?.answer(answer);
      } else {
        server.calls[1]?.lose();
      }
      await Promise.all([read, edit]);
      expect(desk.problem).toBe(problem);
      expect(server.calls).toHaveLength(2);
    }
  );

  test.each(["access", "disconnect", "dismiss"])(
    "drops the confirmation on %s even when the old read finds the same hook",
    async (reason) => {
      const { desk, server } = await opened("1");
      const confirmed = target(desk);
      const read = desk.load();
      const edit = desk.disable(confirmed);
      if (reason === "access") {
        desk.heard({ former: [], kind: "people", people: [] }, null);
      } else if (reason === "disconnect") {
        desk.disconnected();
      } else {
        desk.forget();
      }
      await edit;
      const next = reason === "access" ? undefined : desk.load();
      server.calls[1]?.answer(view("1"));
      server.calls[2]?.answer(view("1"));
      await Promise.all([read, next]);
      expect(server.calls.map(({ method }) => method)).toEqual([
        "routineWebhook",
        "routineWebhook",
        "routineWebhook",
      ]);
    }
  );

  test.each(["1", "2", undefined])(
    "hides issued credentials during a server hint until reading generation %s",
    async (generation) => {
      const { desk, server } = await opened();
      const created = desk.configure("team/project");
      server.calls[1]?.answer({ secret: "issued", view: view("1") });
      await created;
      expect(desk.secret).toBe("issued");

      desk.heard(Event.decode({ type: "routines_changed" })!, null);
      expect(desk.view?.hook).toBeNull();
      expect(desk.view?.manageable).toBe(false);
      expect(desk.secret).toBeNull();
      server.calls[2]?.answer(view(generation));
      await Promise.resolve();
      await Promise.resolve();

      expect(desk.view?.hook?.id).toBe(generation);
      expect(desk.secret).toBe(generation === "1" ? "issued" : null);
    }
  );

  test("checks that the returned generation is still current when news arrives during a rotation", async () => {
    const { desk, server } = await opened("1");
    const rotate = desk.configure("team/project", target(desk));
    desk.heard(Event.decode({ type: "routines_changed" })!, null);
    server.calls[1]?.answer({ secret: "gone", view: view("2") });
    await Promise.resolve();
    expect(desk.secret).toBeNull();
    server.calls[2]?.answer(view("3"));
    await rotate;
    expect(desk.view?.hook?.id).toBe("3");
    expect(desk.secret).toBeNull();
  });

  test("keeps a deferred rotation's secret hidden when a newer hint overtakes its reread", async () => {
    const { desk, server } = await opened("1");
    const hint = Event.decode({ type: "routines_changed" })!;
    const confirmed = target(desk);
    const read = desk.load();
    const rotate = desk.configure("team/project", confirmed);
    server.calls[1]?.answer(view("1"));
    await read;

    desk.heard(hint, null);
    server.calls[2]?.answer({ secret: "issued", view: view("2") });
    await Promise.resolve();
    expect(server.calls[3]?.method).toBe("routineWebhook");
    server.calls[3]?.answer(view("2"));
    queueMicrotask(() => desk.heard(hint, null));
    await Promise.resolve();
    await Promise.resolve();
    expect(desk.secret).toBeNull();
    expect(server.calls[4]?.method).toBe("routineWebhook");

    server.calls[4]?.answer(view("3"));
    await rotate;
    expect(desk.view?.hook?.id).toBe("3");
    expect(desk.secret).toBeNull();
  });

  test.each([
    { code: undefined, confirmed: "1", offline: true, secret: "issued" },
    { code: undefined, confirmed: "2", offline: true, secret: null },
    { code: "forbidden", confirmed: "1", offline: false, secret: null },
  ])(
    "keeps an acknowledged credential hidden across a failed check ($code, hook $confirmed)",
    async ({ code, confirmed, offline, secret }) => {
      const { desk, server } = await opened();
      const created = desk.configure("team/project");
      desk.heard(Event.decode({ type: "routines_changed" })!, null);
      server.calls[1]?.answer({ secret: "issued", view: view("1") });
      await Promise.resolve();
      server.calls[2]?.lose(offline, code);
      await created;
      expect(desk.view).toBeNull();
      expect(desk.secret).toBeNull();

      const checked = desk.load();
      server.calls[3]?.answer(view(confirmed));
      await checked;
      expect(desk.secret).toBe(secret);
    }
  );

  test("counts a secret as not copied until that same one is, also while a read hides it", async () => {
    const { desk, server } = await opened();
    expect(desk.uncopied).toBe(false);
    const created = desk.configure("team/project");
    expect(desk.uncopied).toBe(false);
    server.calls[1]?.answer({ secret: "first", view: view("1") });
    await created;
    expect(desk.uncopied).toBe(true);

    const read = desk.load();
    expect([desk.secret, desk.uncopied]).toEqual([null, true]);
    desk.copied("first");
    expect(desk.uncopied).toBe(false);
    server.calls[2]?.answer(view("1"));
    await read;
    expect([desk.secret, desk.uncopied]).toEqual(["first", false]);

    const rotated = desk.configure("team/project", target(desk));
    server.calls[3]?.answer({ secret: "second", view: view("2") });
    await rotated;
    expect(desk.uncopied).toBe(true);
    // The clipboard may answer late, for the one of before.
    desk.copied("first");
    expect(desk.uncopied).toBe(true);
    desk.copied("second");
    expect(desk.uncopied).toBe(false);
  });

  test("has no secret to lose once another change replaces it or this sheet may no longer have it", async () => {
    for (const ends of [
      (desk: RoutineWebhookDesk) => desk.forget(),
      (desk: RoutineWebhookDesk) => desk.follow(null),
      (desk: RoutineWebhookDesk) => void desk.disable(target(desk)),
    ]) {
      const { desk, server } = await opened();
      const created = desk.configure("team/project");
      server.calls[1]?.answer({ secret: "first", view: view("1") });
      await created;
      expect(desk.uncopied).toBe(true);
      ends(desk);
      expect(desk.uncopied).toBe(false);
    }
  });

  // Going to GitHub to paste the address is enough to lose the line: it closes behind an app that is away.
  describe("with the line gone over a secret nobody copied", () => {
    async function away() {
      const { desk, server } = await opened();
      const created = desk.configure("team/project");
      server.calls[1]?.answer({ secret: "issued", view: view("1") });
      await created;
      expect([desk.secret, desk.uncopied]).toEqual(["issued", true]);
      const late = desk.load();
      server.isLive = false;
      desk.disconnected();
      return { desk, late, server };
    }

    test("shows it again only once a read finds the same hook", async () => {
      const { desk, late, server } = await away();
      const hidden = [null, null, true];
      const now = () => [desk.view, desk.secret, desk.uncopied];
      expect(now()).toEqual(hidden);
      expect(JSON.stringify(desk)).not.toContain("issued");
      // What was asked before the line went says nothing of what happened since.
      server.calls[2]?.answer(view("1"));
      await late;
      await desk.load();
      expect(now()).toEqual(hidden);
      expect(server.calls).toHaveLength(3);

      server.isLive = true;
      const lost = desk.load();
      expect(now()).toEqual(hidden);
      server.calls[3]?.lose();
      await lost;
      expect(now()).toEqual(hidden);

      const read = desk.load();
      expect(now()).toEqual(hidden);
      server.calls[4]?.answer(view("1"));
      await read;
      expect([desk.problem, ...now()]).toEqual([
        null,
        view("1"),
        "issued",
        true,
      ]);
      desk.copied("issued");
      expect(desk.uncopied).toBe(false);
    });

    test.each([
      ["someone rotated it", (call: Call) => call.answer(view("2"))],
      ["someone turned it off", (call: Call) => call.answer(view())],
      [
        "this person may no longer manage it",
        (call: Call) => call.answer({ ...view("1"), manageable: false }),
      ],
      ["the server refuses", (call: Call) => call.lose(false, "forbidden")],
    ])("forgets it for good when the read says %s", async (_, answers) => {
      const { desk, server } = await away();
      server.isLive = true;
      const read = desk.load();
      answers(server.calls[3]!);
      await read;
      expect([desk.secret, desk.uncopied]).toEqual([null, false]);
      const again = desk.load();
      server.calls[4]?.answer(view("1"));
      await again;
      expect(desk.view?.hook?.id).toBe("1");
      expect([desk.secret, desk.uncopied]).toEqual([null, false]);
    });

    test.each([
      ["this person is signed out", (desk: RoutineWebhookDesk) => desk.forget()],
      ["the routine is gone", (desk: RoutineWebhookDesk) => desk.follow(null)],
      [
        "people's access changes",
        (desk: RoutineWebhookDesk) =>
          desk.heard({ former: [], kind: "people", people: [] }, null),
      ],
    ])("forgets it at once when %s", async (_, ends) => {
      const { desk, server } = await away();
      ends(desk);
      expect(desk.uncopied).toBe(false);
      server.isLive = true;
      desk.follow(routine);
      const read = desk.load();
      server.calls[3]?.answer(view("1"));
      await read;
      expect(desk.view?.hook?.id).toBe("1");
      expect(desk.secret).toBeNull();
    });
  });

  test("keeps the secret of a change the server took when the line goes before the read after it ends", async () => {
    const { desk, server } = await opened("1");
    const change = desk.configure("team/project", target(desk));
    desk.heard({ kind: "routinesChanged" }, null);
    server.calls[1]?.answer({ secret: "second", view: view("2") });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(server.calls.at(-1)?.method).toBe("routineWebhook");
    desk.disconnected();
    server.calls[2]?.lose();
    await change;
    // It is known that the change was made: there is nothing to confirm.
    expect([desk.problem, desk.secret, desk.uncopied]).toEqual([
      null,
      null,
      true,
    ]);
    const read = desk.load();
    server.calls[3]?.answer(view("2"));
    await read;
    expect([desk.problem, desk.secret]).toEqual([null, "second"]);
  });

  test.each([
    ["an answer", (call: Call) => call.answer(view())],
    ["a refusal", (call: Call) => call.lose(false, "conflict")],
    ["no answer", (call: Call) => call.lose()],
  ])(
    "waits for a change, and only a change, until it ends with %s",
    async (_, ends) => {
      const { desk, server } = await opened("1");
      const confirmed = target(desk);
      const read = desk.load();
      expect([desk.busy, desk.waiting]).toEqual([true, false]);
      // Confirmed while the read goes: it is sent when that ends.
      const change = desk.disable(confirmed);
      expect(desk.waiting).toBe(true);
      server.calls[1]?.answer(view("1"));
      await read;
      expect(server.calls.at(-1)?.method).toBe("removeRoutineWebhook");
      expect(desk.waiting).toBe(true);
      ends(server.calls[2]!);
      await new Promise((resolve) => setTimeout(resolve, 0));
      // Without a good answer it is read again, and that ends it.
      server.calls[3]?.answer(view("1"));
      await change;
      expect(desk.waiting).toBe(false);
    }
  );

  test.each([
    { answer: { secret: "first", view: view("2") }, uncopied: true },
    { answer: view(), uncopied: false },
  ])(
    "doesn't wait for the read that follows a change the server took ($uncopied)",
    async ({ answer, uncopied }) => {
      const { desk, server } = await opened("1");
      const change = uncopied
        ? desk.configure("team/project", target(desk))
        : desk.disable(target(desk));
      // The server tells every screen before it answers this one.
      desk.heard({ kind: "routinesChanged" }, null);
      expect(desk.waiting).toBe(true);
      let drawn = true;
      const stop = desk.subscribe(() => {
        drawn = desk.waiting;
      });
      server.calls[1]?.answer(answer);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(server.calls.at(-1)?.method).toBe("routineWebhook");
      expect([desk.busy, desk.waiting, drawn]).toEqual([true, false, false]);
      expect([desk.secret, desk.uncopied]).toEqual([null, uncopied]);
      server.calls[2]?.answer(uncopied ? view("2") : view());
      await change;
      expect(desk.secret).toBe(uncopied ? "first" : null);
      stop();
    }
  );
});
