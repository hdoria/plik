// The step of a browser proof that saves something, when the network cuts its
// request, or a file that the page needs for it (test/helpers/cut-request.ts).
import type { Page } from "playwright";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { sendAgainIfCut } from "./helpers/cut-request";
import { Gate } from "./helpers/gate";

const CUT = "net::ERR_NETWORK_CHANGED";
const failure = new Error("Timeout 20000ms exceeded.");

// Neither comes nor gives up.
const never = async (): Promise<void> => {
  await new Promise(() => {
    // Nothing settles it.
  });
};
const comes = async (): Promise<void> => {
  // At once.
};
const fails = async (): Promise<void> => {
  throw failure;
};

type Hears = (request: unknown) => void;
const ears = new Set<Hears>();
const page = (): Pick<Page, "off" | "on"> => {
  const fake = {
    off: (_: string, hears: Hears) => ears.delete(hears),
    on: (_: string, hears: Hears) => ears.add(hears),
  };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the only two of a page that are used
  return fake as unknown as Pick<Page, "off" | "on">;
};
const lose = (errorText: string, method: string, path = "/rpc?c=1"): void => {
  for (const hears of ears) {
    hears({
      failure: () => ({ errorText }),
      postDataJSON: () => ({ id: 1, method }),
      url: () => `http://127.0.0.1:4000${path}`,
    });
  }
};

beforeEach(() => {
  ears.clear();
});

describe("a change that a proof asks the page for", () => {
  it("is sent once when it is answered", async () => {
    const send = vi.fn<() => Promise<void>>(comes);
    await sendAgainIfCut(page(), {
      answered: comes,
      call: "connectAiProvider",
      send,
      unconfirmed: never,
    });
    expect(send).toHaveBeenCalledOnce();
    expect(ears.size).toBe(0);
  });

  it("is sent once more when the network cut it", async () => {
    const send = vi
      .fn<() => Promise<void>>(comes)
      .mockImplementationOnce(async () => {
        lose(CUT, "connectAiProvider");
      });
    const answered = vi
      .fn<() => Promise<void>>(comes)
      .mockImplementationOnce(never);
    await sendAgainIfCut(page(), {
      answered,
      call: "connectAiProvider",
      send,
      unconfirmed: comes,
    });
    expect(send).toHaveBeenCalledTimes(2);
    expect(ears.size).toBe(0);
  });

  it("is over when the server had taken the one that was cut", async () => {
    const took = new Gate();
    // The dialog closed: there is nowhere to type it again.
    const send = vi
      .fn<() => Promise<void>>(async () => {
        took.open();
        throw new Error("Element is not attached to the DOM");
      })
      .mockImplementationOnce(async () => {
        lose(CUT, "connectAiProvider");
      });
    await expect(
      sendAgainIfCut(page(), {
        answered: async () => {
          await took.passed();
        },
        call: "connectAiProvider",
        send,
        unconfirmed: comes,
      })
    ).resolves.toBeUndefined();
  });

  it("is never sent a third time", async () => {
    const send = vi.fn<() => Promise<void>>(async () => {
      lose(CUT, "connectAiProvider");
    });
    const answered = vi
      .fn<() => Promise<void>>(fails)
      .mockImplementationOnce(async () => {
        await new Promise((_resolve, reject) => {
          setTimeout(() => {
            reject(failure);
          }, 5);
        });
      });
    await expect(
      sendAgainIfCut(page(), {
        answered,
        call: "connectAiProvider",
        send,
        unconfirmed: comes,
      })
    ).rejects.toThrow("no answer to it sent once more");
    expect(send).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["lost for another reason", "net::ERR_FAILED", "connectAiProvider", "/rpc"],
    ["not the one that was cut", CUT, "aiSettings", "/rpc"],
    ["not a call of the app", CUT, "connectAiProvider", "/viewing"],
  ])("fails when it was %s", async (_, errorText, method, path) => {
    const send = vi.fn<() => Promise<void>>(async () => {
      lose(errorText, method, path);
    });
    await expect(
      sendAgainIfCut(page(), {
        answered: never,
        call: "connectAiProvider",
        send,
        unconfirmed: comes,
      })
    ).rejects.toThrow("it was not the network that cut it");
    expect(send).toHaveBeenCalledOnce();
    expect(ears.size).toBe(0);
  });

  it("fails as before when neither an answer nor a doubt comes", async () => {
    const send = vi.fn<() => Promise<void>>(async () => {
      lose(CUT, "connectAiProvider");
    });
    await expect(
      sendAgainIfCut(page(), {
        answered: fails,
        call: "connectAiProvider",
        send,
        unconfirmed: fails,
      })
    ).rejects.toBe(failure);
    expect(send).toHaveBeenCalledOnce();
  });
});

describe("a change that needs a file first, as a language does", () => {
  const FILE = "/assets/en-1.js";
  const pick = async (
    send: () => Promise<void>,
    answered: () => Promise<void>
  ): Promise<void> => {
    await sendAgainIfCut(page(), {
      answered,
      call: "setMyLanguage",
      file: `http://127.0.0.1:4000${FILE}`,
      send,
      unconfirmed: comes,
    });
  };

  it.each([
    ["the file", FILE],
    ["the call, once the file came", "/rpc?c=1"],
  ])("is sent once more when the network cut %s", async (_, path) => {
    const send = vi
      .fn<() => Promise<void>>(comes)
      .mockImplementationOnce(async () => {
        lose(CUT, "setMyLanguage", path);
      });
    const answered = vi
      .fn<() => Promise<void>>(comes)
      .mockImplementationOnce(never);
    await pick(send, answered);
    expect(send).toHaveBeenCalledTimes(2);
    expect(ears.size).toBe(0);
  });

  it("is never sent a third time when the network cuts the file twice", async () => {
    const send = vi.fn<() => Promise<void>>(async () => {
      lose(CUT, "", FILE);
    });
    const answered = vi
      .fn<() => Promise<void>>(fails)
      .mockImplementationOnce(async () => {
        await new Promise((_resolve, reject) => {
          setTimeout(() => {
            reject(failure);
          }, 5);
        });
      });
    await expect(pick(send, answered)).rejects.toThrow(
      "no answer to it sent once more"
    );
    expect(send).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["was lost for another reason", "net::ERR_CONNECTION_RESET", FILE],
    ["is another one", CUT, "/assets/tr-1.js"],
  ])("fails when the file %s", async (_, errorText, path) => {
    const send = vi.fn<() => Promise<void>>(async () => {
      lose(errorText, "", path);
    });
    await expect(pick(send, never)).rejects.toThrow(
      "it was not the network that cut it"
    );
    expect(send).toHaveBeenCalledOnce();
  });

  it("fails when the server refused the file", async () => {
    const send = vi.fn<() => Promise<void>>(comes);
    await expect(pick(send, never)).rejects.toThrow("nothing was lost");
    expect(send).toHaveBeenCalledOnce();
  });
});
