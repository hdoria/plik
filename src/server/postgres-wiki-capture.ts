import type { Pool } from "pg";

import type { AiServices } from "../core/postgres/ai-services";
import { Refusal } from "../core/postgres/refusal";
import { setWikiCapture } from "../core/postgres/wiki-capture";
import type { NewWikiChange } from "../core/postgres/wiki-changes";
import {
  readForWiki,
  resumeWikiReadings,
} from "../core/postgres/wiki-readings";
import type { Params } from "../shared/rpc";
import { limitError, paramsError } from "../shared/rpc-shapes";
import type { PostgresChatPages } from "./postgres-chat";

const METHOD = "setWikiCapture";

function check(params: unknown): asserts params is Params<typeof METHOD> {
  const wrong = paramsError(METHOD, params) ?? limitError(METHOD, params);
  if (wrong !== undefined) {
    throw new Refusal(wrong);
  }
}

export async function serveWikiCapture(
  pages: PostgresChatPages,
  pool: Pool,
  service: AiServices,
  proposed: (change: NewWikiChange) => void,
  failed: () => void
): Promise<() => Promise<void>> {
  await resumeWikiReadings(pool);
  pages.register(METHOD, async ({ person, params }) => {
    check(params);
    await setWikiCapture(
      pages.chat,
      person.id,
      params.conversationId,
      params.on
    );
  });
  const run = async (): Promise<void> => {
    const change = await readForWiki(pool, service);
    if (change !== undefined) {
      proposed({ asked: false, id: change.id });
      pages.tell({ type: "wiki" });
      await pages.tellAdministrators();
    }
  };
  let running: Promise<void> | undefined;
  const checkDue = (): void => {
    if (running === undefined && service.state() === "available") {
      running = run()
        .catch(failed)
        .finally(() => {
          running = undefined;
        });
    }
  };
  const timer = setInterval(checkDue, 1000);
  timer.unref();
  checkDue();
  return async () => {
    clearInterval(timer);
    await running;
  };
}
