// Only main calls the directory and the space. The page picks a listed id.
import { afterEach, expect, test, vi } from "vitest";

import { Door } from "../src/main/door";
import { ServerDoor } from "../src/main/server-door";
import { deferred } from "../src/runner/browser/deferred";
import { setLang } from "../src/shared/lang";

setLang("en");

const CLOUD = "https://plik.chat";
const HELLO = { cloud: true, email: true, name: "Plik", server: "popos" };
const DEVICE = { name: "Mac", platform: "macos" };
const FLOW = "f".repeat(43);
const SELECTION = "s".repeat(43);
const TICKET = "t".repeat(43);
const KEY = `p_${"k".repeat(43)}`;
const FIRST = {
  id: "a",
  name: "A",
  origin: "https://a.plik.chat",
  role: "admin",
};
const SECOND = {
  id: "rio-sul",
  name: "Rio Sul",
  origin: "https://rio-sul.plik.chat",
  role: "member",
};
const CODE = { code: "123456", do: "code" };

const offered = (spaces: unknown[], selection = SELECTION) =>
  Response.json({ selection, spaces });

async function atCode(origin?: string, hello = HELLO) {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(hello))
    .mockResolvedValueOnce(Response.json({ flow: FLOW, resendIn: 30 }));
  const known: { id: string; origin: string }[] = [];
  const addSpace = vi.fn<
    (space: { origin: string }, key: string) => string | undefined
  >(({ origin: address }: { origin: string }, _key: string) => {
    const id = String(known.length + 1);
    known.push({ id, origin: address });
    return id;
  });
  const show = vi.fn<(id: string) => Promise<void>>().mockResolvedValue();
  const keep = vi.fn<() => Promise<void>>().mockResolvedValue();
  const door = new Door({
    canKeep: () => true,
    changed: vi.fn<() => void>(),
    door: (address) => new ServerDoor(address, DEVICE, fetcher),
    keep,
    lang: () => "en",
    server: () => origin,
    spaces: { addSpace, show, summary: () => known },
  });
  await door.act({ do: "email", email: "ana@example.com" });
  return { addSpace, door, fetcher, keep, known, show };
}

afterEach(() => {
  vi.useRealTimers();
});

test("opens a single space directly, with secrets only in the two POST bodies", async () => {
  const { addSpace, door, fetcher, keep, show } = await atCode();
  fetcher
    .mockResolvedValueOnce(offered([FIRST]))
    .mockResolvedValueOnce(Response.json({ ticket: TICKET }))
    .mockResolvedValueOnce(Response.json({ key: KEY }));
  const after = await door.act(CODE);
  expect(fetcher.mock.calls.map(([url]) => url)).toStrictEqual([
    ...Array.from({ length: 4 }, () => `${CLOUD}/sign-in`),
    `${FIRST.origin}/cloud/enter`,
  ]);
  for (const [, options] of fetcher.mock.calls) {
    expect(options?.redirect).toBe("manual");
    expect(options?.signal).toBeInstanceOf(AbortSignal);
  }
  expect(fetcher.mock.calls[3]?.[1]).toMatchObject({
    body: JSON.stringify({ do: "space", id: FIRST.id, selection: SELECTION }),
    method: "POST",
  });
  expect(fetcher.mock.calls[4]?.[1]).toMatchObject({
    body: JSON.stringify({ ticket: TICKET, ...DEVICE }),
    method: "POST",
  });
  expect(addSpace).toHaveBeenCalledWith(
    expect.objectContaining({ origin: FIRST.origin }),
    KEY
  );
  expect(show).toHaveBeenCalledWith("1");
  expect(keep).not.toHaveBeenCalled();
  expect(after).toMatchObject({ go: { do: "email" }, host: "plik.chat" });
  for (const secret of [FLOW, SELECTION, TICKET, KEY]) {
    expect(JSON.stringify(after)).not.toContain(secret);
  }
});

test("chooses by name, can add two with one code, and never signs over an existing account", async () => {
  const { addSpace, door, fetcher, show } = await atCode();
  fetcher
    .mockResolvedValueOnce(offered([FIRST, SECOND]))
    .mockResolvedValueOnce(Response.json({ ticket: TICKET }))
    .mockResolvedValueOnce(Response.json({ key: KEY }))
    .mockResolvedValueOnce(Response.json({ ticket: "u".repeat(43) }))
    .mockResolvedValueOnce(Response.json({ key: `p_${"j".repeat(43)}` }));
  const choice = await door.act(CODE);
  expect(choice.spaces).toStrictEqual([
    { host: "a.plik.chat", id: FIRST.id, name: FIRST.name },
    { host: "rio-sul.plik.chat", id: SECOND.id, name: SECOND.name },
  ]);
  expect(JSON.stringify(choice)).not.toContain(SELECTION);
  await door.act({ do: "space", id: "not-listed" });
  expect(fetcher).toHaveBeenCalledTimes(3);
  const added = await door.act({ do: "add", id: SECOND.id });
  expect(added.spaces?.[1]?.saved).toBe("1");
  expect(show).not.toHaveBeenCalled();
  await door.act({ do: "space", id: SECOND.id });
  expect(fetcher).toHaveBeenCalledTimes(5);
  await door.act({ do: "space", id: FIRST.id });
  expect(show).toHaveBeenCalledWith("2");
  expect(addSpace).toHaveBeenCalledTimes(2);
  expect(door.view().spaces).toBeUndefined();
});

test("marks the saved account instead of replacing it behind the person's back", async () => {
  const { addSpace, door, fetcher, known, show } = await atCode();
  known.push({ id: "saved", origin: FIRST.origin });
  fetcher.mockResolvedValueOnce(offered([FIRST]));
  const view = await door.act(CODE);
  expect(view.spaces?.[0]?.saved).toBe("saved");
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(addSpace).not.toHaveBeenCalled();
  expect(show).not.toHaveBeenCalled();
});

test.each([
  { origin: "https://other.example" },
  { origin: "https://plik.chat:8443" },
])(
  "an unverified directory at $origin cannot choose another server",
  async ({ origin }) => {
    const { door, fetcher } = await atCode(origin);
    fetcher.mockResolvedValueOnce(offered([FIRST]));
    const view = await door.act(CODE);
    expect(view.spaces).toBeUndefined();
    expect(view.error).toBeDefined();
    expect(fetcher).toHaveBeenCalledTimes(3);
  }
);

test.each([
  { id: "-a", origin: "https://-a.plik.chat" },
  { id: "ab-", origin: "https://ab-.plik.chat" },
  { id: "a.b", origin: "https://a.b.plik.chat" },
  { id: "A", origin: "https://A.plik.chat" },
  { id: "a".repeat(64), origin: `https://${"a".repeat(64)}.plik.chat` },
  { origin: "https://a.plik.chat:443" },
  { origin: "https://other.plik.chat" },
  { origin: "https://a.plik.chat/" },
  { origin: "https://a.plik.chat.example" },
  { origin: "https://x@a.plik.chat" },
  { name: "A\u202E" },
  { name: "x".repeat(41) },
  { role: "visitor" },
])("doesn't disclose invalid space details from %j", async (bad) => {
  const { door, fetcher } = await atCode();
  fetcher.mockResolvedValueOnce(offered([{ ...FIRST, ...bad }, SECOND]));
  const view = await door.act(CODE);
  expect(view.error).toBeDefined();
  expect(view.spaces).toBeUndefined();
  expect(fetcher).toHaveBeenCalledTimes(3);
});

test("a selection expires after ten minutes even while the list is on screen", async () => {
  vi.useFakeTimers();
  const { door, fetcher } = await atCode();
  fetcher.mockResolvedValueOnce(offered([FIRST, SECOND]));
  await door.act(CODE);
  expect(door.view().spaces).toHaveLength(2);
  vi.advanceTimersByTime(600_000);
  expect(door.view().go?.do).toBe("email");
  expect(door.view().error).toBeDefined();
  await door.act({ do: "space", id: FIRST.id });
  expect(fetcher).toHaveBeenCalledTimes(3);
});

test.each(["code", "ticket", "key"])(
  "leaving the page ignores a late %s",
  async (stage) => {
    const { door, fetcher, addSpace, show } = await atCode();
    const pending = deferred<Response>();
    const replies = [
      offered([FIRST]),
      Response.json({ ticket: TICKET }),
      Response.json({ key: KEY }),
    ];
    const index = ["code", "ticket", "key"].indexOf(stage);
    for (const response of replies.slice(0, index)) {
      fetcher.mockResolvedValueOnce(response);
    }
    fetcher.mockReturnValueOnce(pending.promise);
    const acting = door.act(CODE);
    await vi.waitFor(() => {
      expect(fetcher).toHaveBeenCalledTimes(index + 3);
    });
    door.restart();
    pending.resolve(replies[index]!);
    await acting;
    expect(door.view().spaces).toBeUndefined();
    expect(show).not.toHaveBeenCalled();
    expect(addSpace).not.toHaveBeenCalled();
    expect(
      fetcher.mock.calls.filter(
        ([url]) => typeof url === "string" && !url.endsWith("/sign-out")
      )
    ).toHaveLength(index + 3);
  }
);

test("a revoked space or expired request asks for another code", async () => {
  const { door, fetcher, addSpace } = await atCode();
  fetcher
    .mockResolvedValueOnce(offered([FIRST]))
    .mockResolvedValueOnce(Response.json({ ticket: TICKET }))
    .mockResolvedValueOnce(Response.json({ key: KEY }, { status: 410 }));
  const view = await door.act(CODE);
  expect(view.go?.do).toBe("email");
  expect(view.error).toBeDefined();
  expect(addSpace).not.toHaveBeenCalled();
});

test.each([
  [200, { ticket: "short" }],
  [302, { ticket: TICKET }],
  [503, { ticket: TICKET }],
])(
  "a refused or invalid ticket (%i) never leaves the directory",
  async (status, body) => {
    const { door, fetcher, addSpace } = await atCode();
    fetcher
      .mockResolvedValueOnce(offered([FIRST]))
      .mockResolvedValueOnce(Response.json(body, { status }));
    const view = await door.act(CODE);
    expect(view.error).toBeDefined();
    expect(JSON.stringify(view)).not.toContain(TICKET);
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(addSpace).not.toHaveBeenCalled();
  }
);

test.each(["lost", "invalid", "temporary", "redirect"])(
  "a %s answer from a space cannot save or repeat that attempt",
  async (issue) => {
    const { door, fetcher, show, addSpace } = await atCode();
    fetcher
      .mockResolvedValueOnce(offered([FIRST, SECOND]))
      .mockResolvedValueOnce(Response.json({ ticket: TICKET }));
    if (issue === "lost") {
      fetcher.mockRejectedValueOnce(new TypeError("private network details"));
    } else {
      const refused = issue === "temporary" ? 503 : 302;
      fetcher.mockResolvedValueOnce(
        issue === "invalid"
          ? Response.json({ key: TICKET })
          : Response.json({ key: KEY }, { status: refused })
      );
    }
    await door.act(CODE);
    const result = await door.act({ do: "space", id: FIRST.id });
    expect(result.error).toContain("couldn’t confirm");
    expect(result.spaces?.map(({ id }) => id)).toStrictEqual([SECOND.id]);
    expect(JSON.stringify(result)).not.toContain("private network details");
    await door.act({ do: "space", id: FIRST.id });
    expect(fetcher).toHaveBeenCalledTimes(5);
    expect(show).not.toHaveBeenCalled();
    expect(addSpace).not.toHaveBeenCalled();
  }
);

test("discards a received key if storage failed", async () => {
  const { door, fetcher, show, addSpace } = await atCode();
  addSpace.mockReturnValueOnce(undefined);
  fetcher
    .mockResolvedValueOnce(offered([FIRST]))
    .mockResolvedValueOnce(Response.json({ ticket: TICKET }))
    .mockResolvedValueOnce(Response.json({ key: KEY }))
    .mockResolvedValueOnce(Response.json({}));
  const view = await door.act(CODE);
  expect(view.error).toContain("kept safely");
  expect(view.spaces).toBeUndefined();
  expect(fetcher.mock.calls.at(-1)?.[0]).toBe(`${FIRST.origin}/sign-out`);
  expect(show).not.toHaveBeenCalled();
});

test.each(["", "a".repeat(42), "x".repeat(44), "!".repeat(43)])(
  "rejects an invalid selection %j",
  async (token) => {
    const { door, fetcher } = await atCode();
    fetcher.mockResolvedValueOnce(offered([FIRST], token));
    const view = await door.act(CODE);
    expect(view.error).toBeDefined();
    expect(view.spaces).toBeUndefined();
    expect(fetcher).toHaveBeenCalledTimes(3);
  }
);

test("neither unconfirmed content nor repeated ids can determine a destination", async () => {
  const { door, fetcher } = await atCode();
  fetcher.mockResolvedValueOnce(offered([FIRST, FIRST]));
  const view = await door.act(CODE);
  expect(view.spaces).toBeUndefined();
  expect(fetcher).toHaveBeenCalledTimes(3);
});

test("nothing is opened when an email no longer belongs to a space", async () => {
  const { door, fetcher } = await atCode();
  fetcher.mockResolvedValueOnce(offered([]));
  const view = await door.act(CODE);
  expect(view.go?.do).toBe("email");
  expect(view.error).toContain("No spaces");
  expect(fetcher).toHaveBeenCalledTimes(3);
});

test("the public address must identify itself before the app sends an email", async () => {
  const { door, fetcher } = await atCode(CLOUD, { ...HELLO, cloud: false });
  expect(fetcher).toHaveBeenCalledOnce();
  expect(door.view().error).toBeDefined();
});

test("a second click while the ticket is being issued cannot spend another one", async () => {
  const { door, fetcher } = await atCode();
  const ticket = deferred<Response>();
  fetcher
    .mockResolvedValueOnce(offered([FIRST, SECOND]))
    .mockReturnValueOnce(ticket.promise)
    .mockResolvedValueOnce(Response.json({ key: KEY }));
  await door.act(CODE);
  const first = door.act({ do: "add", id: FIRST.id });
  await door.act({ do: "space", id: FIRST.id });
  ticket.resolve(Response.json({ ticket: TICKET }));
  await first;
  expect(fetcher).toHaveBeenCalledTimes(5);
});

test("a lost proof asks for a fresh code without treating an error body as an invite", async () => {
  const { door, fetcher, keep } = await atCode();
  fetcher.mockResolvedValueOnce(
    Response.json(
      {
        join: { role: "member", by: SELECTION },
        key: KEY,
      },
      { status: 503 }
    )
  );
  const result = await door.act(CODE);
  expect(result.go?.do).toBe("email");
  expect(result.error).toContain("couldn’t confirm");
  expect(JSON.stringify(result)).not.toContain(SELECTION);
  expect(keep).not.toHaveBeenCalled();
});

test("a failed window open doesn't hand the page a system error", async () => {
  const { door, fetcher, show } = await atCode();
  show.mockRejectedValueOnce(new Error("system details"));
  fetcher
    .mockResolvedValueOnce(offered([FIRST]))
    .mockResolvedValueOnce(Response.json({ ticket: TICKET }))
    .mockResolvedValueOnce(Response.json({ key: KEY }));
  const result = await door.act(CODE);
  expect(result.error).toBeDefined();
  expect(JSON.stringify(result)).not.toContain("system details");
});
