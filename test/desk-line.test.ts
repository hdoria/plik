// How a page asks for an agent's desktop (src/renderer/src/desk-line.ts): one
// picture after the other, again when one is lost, and none once it is over.
import { once } from "node:events";
import { setTimeout } from "node:timers/promises";

import { afterEach, describe, expect, it, vi } from "vitest";

import { act, NotOursError, watch } from "../src/renderer/src/desk-line";

const turn = { agentId: "agent:lia", id: "d1", turn: 3 };
const picture = (seq: number): Response =>
  new Response(`picture ${seq}`, { headers: { "x-desk-picture": `${seq}` } });
const status = (code: number): Response =>
  new Response(code === 204 ? null : "{}", { status: code });

const lost = (): Response => {
  throw new TypeError("no network");
};

const answering = (...answers: (() => Response)[]) => {
  const asked: string[] = [];
  const get = vi.fn<typeof fetch>(async (address, init) => {
    asked.push(typeof address === "string" ? address : "");
    const answer = answers.shift();
    if (answer !== undefined) {
      return answer();
    }
    // Nothing changes from here on.
    if (init?.signal) {
      await once(init.signal, "abort");
    }
    throw new Error("aborted");
  });
  vi.stubGlobal("fetch", get);
  return { asked, get };
};

const watching = () => {
  const ends = new AbortController();
  const shown: string[] = [];
  const came: boolean[] = [];
  const isOver = vi.fn<() => void>();
  const over = watch(turn, ends.signal, {
    comes: (yes) => {
      came.push(yes);
    },
    isOver,
    show: async (blob) => {
      shown.push(await blob.text());
    },
  });
  const end = async (): Promise<void> => {
    ends.abort();
    await over;
  };
  return { came, end, isOver, shown };
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a page that watches an agent's desktop", () => {
  it("asks for the picture after the one it shows, on its turn", async () => {
    const { asked, get } = answering(
      () => picture(4),
      () => status(204),
      () => picture(9)
    );
    const { came, end, shown } = watching();
    await vi.waitFor(() => {
      expect(asked).toHaveLength(4);
    });
    await end();
    expect(shown).toStrictEqual(["picture 4", "picture 9"]);
    expect(asked).toStrictEqual(
      [0, 4, 4, 9].map(
        (after) => `./desk/agent%3Alia/picture?after=${after}&id=d1&turn=3`
      )
    );
    expect(came).not.toContain(false);
    // It is over at once, and nothing else is asked.
    await setTimeout(5);
    expect(get).toHaveBeenCalledTimes(4);
  });

  it("says that none comes from the second lost on, and asks again", async () => {
    vi.useFakeTimers();
    const { asked } = answering(
      lost,
      () => status(503),
      lost,
      () => picture(1)
    );
    const { came, end, isOver, shown } = watching();
    await vi.advanceTimersByTimeAsync(900);
    expect([came, asked.length]).toStrictEqual([[], 1]);
    await vi.advanceTimersByTimeAsync(100);
    expect([came, asked.length]).toStrictEqual([[false], 2]);
    await vi.advanceTimersByTimeAsync(1900);
    expect(asked).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(3100);
    expect(shown).toStrictEqual(["picture 1"]);
    expect(came).toStrictEqual([false, false, true]);
    expect(isOver).not.toHaveBeenCalled();
    await end();
  });

  it("has how it stands read again when it is on another turn", async () => {
    for (const code of [401, 403, 409]) {
      answering(() => status(code));
      const { end, isOver } = watching();
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await vi.waitFor(() => {
        expect(isOver).toHaveBeenCalledOnce();
      });
      // oxlint-disable-next-line no-await-in-loop -- as above
      await end();
    }
  });
});

describe("a page that acts on an agent's desktop", () => {
  it("says its turn, and hears no", async () => {
    const { get } = answering(
      () => status(204),
      () => status(409),
      () => status(502)
    );
    await act(turn, [{ do: "type", text: "oi" }]);
    const [address, init] = get.mock.calls[0] ?? [];
    expect(address).toBe("./desk/agent%3Alia/hands");
    expect(init).toMatchObject({
      body: '{"acts":[{"do":"type","text":"oi"}],"id":"d1","turn":3}',
      method: "POST",
    });
    await expect(act(turn, [])).rejects.toBeInstanceOf(NotOursError);
    await expect(act(turn, [])).rejects.toThrow("502");
  });
});
