import type { Page, Request } from "playwright";

import type { Method } from "../../src/shared/rpc";

// What Chromium says of a request under way when the machine's network
// interfaces change, as when a container comes up beside the test.
const CUT = "net::ERR_NETWORK_CHANGED";

type Sent = Pick<Request, "failure" | "postDataJSON" | "url">;

const callOf = (request: Sent): unknown => {
  if (new URL(request.url()).pathname !== "/rpc") {
    return undefined;
  }
  const body: unknown = request.postDataJSON();
  return typeof body === "object" && body !== null && "method" in body
    ? body.method
    : undefined;
};

interface Change {
  // What the page shows once the server answered.
  answered: () => Promise<void>;
  // The call of the app that carries it.
  call: Method;
  // The address of a file that the page brings first, and without which it
  // makes no call.
  file?: string;
  send: () => Promise<void>;
  // The page says that it could not confirm it.
  unconfirmed: () => Promise<void>;
}

// A change that a page asks for, and the app never repeats by itself. When the
// network cut that very request, the test does what a person would: it sends it
// once more. Anything else that leaves it without an answer fails the test.
export const sendAgainIfCut = async (
  page: Pick<Page, "off" | "on">,
  { answered, call, file, send, unconfirmed }: Change
): Promise<void> => {
  // How the network lost it, in Chromium's words.
  let lost = "nothing was lost";
  const hear = (request: Sent): void => {
    if (request.url() === file || callOf(request) === call) {
      lost = request.failure()?.errorText ?? lost;
    }
  };
  page.on("requestfailed", hear);
  try {
    await send();
    const answer = answered();
    const doubt = (async (): Promise<"doubt"> => {
      try {
        await unconfirmed();
      } catch {
        // Nothing was in doubt: only the answer tells.
        await answer;
      }
      return "doubt";
    })();
    if ((await Promise.race([answer, doubt])) !== "doubt") {
      return;
    }
    if (lost !== CUT) {
      throw new Error(
        `The page could not confirm ${call}, and it was not the network that cut it: ${lost}`
      );
    }
    const again = async (): Promise<void> => {
      await send();
      await answered();
    };
    try {
      // The server may have taken the first one, and the page may just find out.
      await Promise.any([answer, again()]);
    } catch (error) {
      throw new Error(
        `${CUT} on ${call}, and then no answer to it sent once more`,
        { cause: error }
      );
    }
  } finally {
    page.off("requestfailed", hear);
  }
};
