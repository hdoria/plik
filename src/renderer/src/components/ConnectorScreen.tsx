// Under an agent's answer, on PostgreSQL: the interface a connected service
// offered with what was read there, a form or a diagram (docs/adr/0011). Only
// whoever asked has it, and it opens when they say so. The page is the
// service's: it runs in a frame that reaches nothing
// (../../../shared/connector-screen.ts), and what it asks for is heard by
// ScreenHost. A change is approved on the card over the field, which is the
// app's own. The answer's text stays above whatever happens here.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

import type { AgentReplyView } from "../../../shared/agents";
import {
  screenSaid,
  SCREEN_CLOSED,
  SCREEN_LIMITS,
  SCREEN_SANDBOX,
} from "../../../shared/connector-screen";
import type {
  OpenedScreen,
  ScreenResult,
} from "../../../shared/connector-screen";
import { L, locale } from "../../../shared/lang";
import type { ToolProposalView } from "../../../shared/tool-approvals";
import type { Message } from "../../../shared/types";
import { productName } from "../brand";
import { ScreenHost } from "../connector-screen-host";
import {
  agentRepliesIn,
  readAgentReplies,
  useRepliesRead,
  useReplyOf,
} from "../postgres-agents";
import { callWithTimeout } from "../rpc";
import { NoAnswer, Refused } from "../rpc-errors";
import { useDark } from "../skin";
import { Icon } from "./ui";

import "../connector-screen.css";

const LEAST_HEIGHT = 80;
// Past the time the server gives the service, and then the time to find out
// what became of what was asked.
const ASKS_MS = 45_000;
const LOOKS_MS = 10_000;
const LOOKS_AGAIN_MS = 2500;

const wordsOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const pause = async (ms: number): Promise<void> => {
  // oxlint-disable-next-line promise/avoid-new -- a timer has no promise here
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
};

// Whether the person's replies there have a request with this number. The one
// that was sent may still be on its way, or the connection may be coming back,
// so it looks more than once.
const isThere = async (
  conversationId: string,
  id: string,
  until = performance.now() + LOOKS_MS
): Promise<boolean> => {
  const read = await readAgentReplies(
    conversationId,
    Math.max(0, until - performance.now())
  );
  // The news may have brought it meanwhile.
  const known = [...(read ?? []), ...agentRepliesIn(conversationId)];
  if (known.some(({ proposal }) => proposal?.id === id)) {
    return true;
  }
  if (performance.now() + LOOKS_AGAIN_MS > until) {
    return false;
  }
  await pause(LOOKS_AGAIN_MS);
  return await isThere(conversationId, id, until);
};

// How a change the card asked for stands, to whoever asked.
const standsAs = (
  { status }: ToolProposalView,
  service: string
): { text: string; waits: boolean } => {
  if (status === "pending" || status === "running") {
    const key =
      status === "pending"
        ? "ui.connectorScreen.waits"
        : "ui.connectorScreen.running";
    return { text: L(key, { service }), waits: true };
  }
  const ends: Partial<Record<ToolProposalView["status"], string>> = {
    done: "ui.connectorScreen.done",
    refused: "ui.connectorScreen.refused",
    unknown: "ui.connectorScreen.unsure",
  };
  const key = ends[status] ?? "ui.connectorScreen.notMade";
  return { text: L(key, { service }), waits: false };
};

// The page hears how its request ended, once it did, from the same news as the
// card over the field.
function useDecisions(
  proposal: ToolProposalView | undefined,
  service: string
): (approval: string) => Promise<ScreenResult> {
  const waiting = useRef(
    new Map<string, { heard: boolean; tell: (result: ScreenResult) => void }>()
  );
  const last = useRef(proposal);
  const settle = (): void => {
    for (const [id, one] of waiting.current) {
      const now = last.current?.id === id ? last.current : undefined;
      if (now !== undefined) {
        one.heard = true;
      }
      const end = now && standsAs(now, service);
      // Gone after it was there: it was taken back, with what asked for it.
      if (end?.waits === false || (now === undefined && one.heard)) {
        waiting.current.delete(id);
        one.tell(
          screenSaid(
            end?.text ?? L("ui.connectorScreen.notMade"),
            now?.status !== "done"
          )
        );
      }
    }
  };
  useEffect(() => {
    last.current = proposal;
    settle();
  });
  return async (approval) =>
    // oxlint-disable-next-line promise/avoid-new -- it ends with the person's decision, which comes as news
    await new Promise((resolve) => {
      waiting.current.set(approval, { heard: false, tell: resolve });
      settle();
    });
}

// How long the page has to tell that somebody touched it, and once it took the
// keyboard by itself. How long a Tab is still on its way, and how often to look
// while the window is not in front.
const TOLD_MS = 100;
const AGAIN_MS = 10;
const TAB_MS = 1000;
const LOOK_MS = 250;
// How many times it may take the keyboard with nobody touching it. Each time, a
// letter of what somebody writes may reach it before the keyboard is back.
const MOST_TAKES = 3;
const WRITTEN_IN = "input, textarea, [contenteditable]";

interface Keyboard {
  // Whether what was pressed in the page was meant for it.
  there: () => boolean;
  // Somebody touched the page.
  touched: () => void;
}

// The page may take the keyboard by itself, and what somebody was writing in
// the conversation would go to the service. It goes back to them, unless they
// went there: by touching the page, which our own words in it tell, or with
// Tab. Told late, it goes to the page again. onInsist: it keeps taking it.
function useOwnKeyboard(
  frame: RefObject<HTMLIFrameElement | null>,
  onInsist: () => void
): RefObject<Keyboard | undefined> {
  const keyboard = useRef<Keyboard>(undefined);
  useEffect(() => {
    const page = frame.current;
    let last = document.activeElement;
    // They went to the page, and to nothing of ours since.
    let theirs = false;
    let tab: { at: number; press: KeyboardEvent } | undefined;
    let returned = Number.NEGATIVE_INFINITY;
    // It took the keyboard once. From then on there is no waiting.
    let takes = false;
    // How many times since somebody last went there.
    let times = 0;
    let waits: number | undefined;
    let looks: number | undefined;
    const taken = (): boolean => {
      if (
        document.activeElement !== page ||
        last?.matches(WRITTEN_IN) !== true
      ) {
        return false;
      }
      // A field that used the Tab, to complete a name, kept the keyboard.
      theirs ||=
        tab !== undefined &&
        !tab.press.defaultPrevented &&
        performance.now() - tab.at < TAB_MS;
      if (theirs) {
        times = 0;
      }
      return !theirs;
    };
    const giveBack = (): void => {
      if (taken() && last instanceof HTMLElement) {
        takes = true;
        returned = performance.now();
        last.focus({ preventScroll: true });
        times += 1;
        if (times === MOST_TAKES) {
          onInsist();
        }
      }
    };
    keyboard.current = {
      there: () => document.activeElement === page && !taken(),
      touched: () => {
        theirs = true;
        times = 0;
        // It said so after the keyboard had gone back.
        if (
          document.activeElement !== page &&
          performance.now() - returned < TAB_MS
        ) {
          page?.focus({ preventScroll: true });
        }
      },
    };
    const ours = new AbortController();
    const { signal } = ours;
    document.addEventListener(
      "focusin",
      () => {
        if (document.activeElement !== page) {
          last = document.activeElement;
          theirs = false;
          tab = undefined;
        }
      },
      { signal }
    );
    document.addEventListener(
      "keydown",
      (press) => {
        theirs = false;
        returned = Number.NEGATIVE_INFINITY;
        tab =
          press.key === "Tab" ? { at: performance.now(), press } : undefined;
      },
      { capture: true, signal }
    );
    window.addEventListener(
      "blur",
      () => {
        // Firefox says who has it only after this.
        window.clearTimeout(waits);
        waits = window.setTimeout(giveBack, takes ? AGAIN_MS : TOLD_MS);
        if (document.activeElement !== page) {
          // Another window is in front. What the page takes meanwhile comes
          // with no other word of it.
          window.clearInterval(looks);
          looks = window.setInterval(giveBack, LOOK_MS);
        }
      },
      { signal }
    );
    window.addEventListener(
      "focus",
      () => {
        window.clearInterval(looks);
        giveBack();
      },
      { signal }
    );
    return () => {
      ours.abort();
      window.clearTimeout(waits);
      window.clearInterval(looks);
    };
  }, [frame, onInsist]);
  return keyboard;
}

interface FrameProps {
  onEnd: (why: string, again?: boolean) => void;
  onLeave: () => void;
  // Nobody can tell what became of its last request.
  onUnsure: () => void;
  opened: OpenedScreen;
  reply: AgentReplyView;
  service: string;
}

// Our own words in the page say that it loaded, right before its frame does.
const LOADED_MS = 1000;

function Frame({
  onEnd,
  onLeave,
  onUnsure,
  opened,
  reply,
  service,
}: FrameProps): ReactNode {
  const frame = useRef<HTMLIFrameElement>(null);
  const host = useRef<ScreenHost>(undefined);
  const loads = useRef(0);
  const here = useRef(false);
  const late = useRef<number>(undefined);
  const dark = useDark();
  const [height, setHeight] = useState(240);
  const decided = useDecisions(reply.proposal, service);
  const now = useRef({ dark, decided, onEnd, onLeave, onUnsure, service });
  useEffect(() => {
    now.current = { dark, decided, onEnd, onLeave, onUnsure, service };
  });
  const insists = useCallback((): void => {
    host.current?.end();
    now.current.onEnd(L("ui.connectorScreen.keyboard"), true);
  }, []);
  const keyboard = useOwnKeyboard(frame, insists);
  useEffect(() => {
    const hears = new ScreenHost({
      ask: async (tool, args, clientId) => {
        try {
          return await callWithTimeout(ASKS_MS, "callConnectorScreen", {
            arguments: args,
            clientId,
            replyId: reply.id,
            tool,
          });
        } catch (error) {
          if (error instanceof Refused && error.code === SCREEN_CLOSED) {
            now.current.onEnd(error.message);
          }
          throw error;
        }
      },
      card: (news) => {
        if (news === "here") {
          here.current = true;
        } else if (news === "touched") {
          keyboard.current?.touched();
        } else if (news === "gone") {
          hears.end();
          now.current.onEnd(L("ui.connectorScreen.left"));
        } else if (
          news === "leave" &&
          // Only whoever is in the page goes back from it.
          document.activeElement === frame.current
        ) {
          now.current.onLeave();
        }
        return (
          news === "touched" ||
          (news === "typed" && keyboard.current?.there() === true)
        );
      },
      decided: async (approval) => await now.current.decided(approval),
      flooded: () => {
        now.current.onEnd(L("ui.connectorScreen.flooded"));
      },
      left: async (id) => await isThere(reply.conversationId, id),
      opened,
      say: (message) => {
        // It has no origin to name. Only its own window is told.
        frame.current?.contentWindow?.postMessage(message, "*");
      },
      size: (asked) => {
        setHeight(
          Math.max(
            LEAST_HEIGHT,
            Math.min(Math.ceil(asked), SCREEN_LIMITS.height)
          )
        );
      },
      unsure: () => {
        now.current.onUnsure();
        return L("ui.connectorScreen.notConfirmed", {
          service: now.current.service,
        });
      },
      welcome: () => ({
        dark: now.current.dark,
        locale: locale(),
        product: productName(),
      }),
      // Only a reading gets here without an answer.
      why: (error) =>
        error instanceof NoAnswer ? L("ui.rpc.notAnswered") : wordsOf(error),
    });
    host.current = hears;
    const hear = (e: MessageEvent): void => {
      const from = frame.current?.contentWindow;
      if (from !== undefined && from !== null && e.source === from) {
        hears.hear(e.data);
      }
    };
    window.addEventListener("message", hear);
    return () => {
      window.removeEventListener("message", hear);
      window.clearTimeout(late.current);
      hears.end();
    };
  }, [opened, reply.conversationId, reply.id, keyboard]);
  useEffect(() => {
    host.current?.theme(dark);
  }, [dark]);
  return (
    <iframe
      allow=""
      className="cscreen__frame"
      // Its page is given once. Another one in its place is not what was
      // opened here.
      onLoad={() => {
        loads.current += 1;
        if (loads.current > 1) {
          host.current?.end();
          onEnd(L("ui.connectorScreen.left"));
          return;
        }
        late.current = window.setTimeout(() => {
          if (!here.current) {
            host.current?.end();
            now.current.onEnd(L("ui.connectorScreen.blank"), true);
          }
        }, LOADED_MS);
      }}
      ref={frame}
      referrerPolicy="no-referrer"
      sandbox={SCREEN_SANDBOX}
      src={opened.page}
      style={{ height }}
      title={L("ui.connectorScreen.frame", { service })}
    />
  );
}

type Phase =
  | { at: "closed" }
  | { at: "open"; opened: OpenedScreen }
  | { at: "opening" }
  // again: another try may help.
  | { again: boolean; at: "over"; why: string };
const CLOSED: Phase = { at: "closed" };

const seeRequest = (id: string): void => {
  document
    .querySelector<HTMLElement>(
      `[data-proposal="${CSS.escape(id)}"] .approval__title`
    )
    ?.focus();
};

function Asked({
  proposal,
  service,
  unsure,
}: {
  proposal: ToolProposalView | undefined;
  service: string;
  // Whether a later one was asked for that nobody can find.
  unsure: boolean;
}): ReactNode {
  const stands = proposal && standsAs(proposal, service);
  return (
    <>
      <div className="cscreen__asked" role="status">
        {stands?.text}
        {proposal?.status === "pending" && (
          <button
            className="link"
            onClick={() => {
              seeRequest(proposal.id);
            }}
            type="button"
          >
            {L("ui.connectorScreen.seeRequest")}
          </button>
        )}
      </div>
      <div className="cscreen__asked" role="status">
        {unsure && L("ui.connectorScreen.notConfirmed", { service })}
      </div>
    </>
  );
}

function Card({
  lost,
  reply,
  service,
}: {
  // It can't open any more, whatever was there.
  lost: boolean;
  reply: AgentReplyView;
  service: string;
}): ReactNode {
  const title = useId();
  const [phase, setPhase] = useState<Phase>(CLOSED);
  const button = useRef<HTMLButtonElement>(null);
  // The request that was there when nobody could tell of the one after it, and
  // whether it was over by then. Another one in its place may be the lost one.
  const [lostAfter, setLostAfter] = useState<{
    id: string | undefined;
    over: boolean;
  }>();
  const last = reply.proposal;
  const isLost = lostAfter !== undefined && lostAfter.id === last?.id;
  // Closed, or opened again, before the answer came: that one is for nobody.
  const turn = useRef(0);
  const on = phase.at === "open" || phase.at === "opening";
  if (lost && on) {
    setPhase({
      again: false,
      at: "over",
      why: L("shared.connectorScreen.closed"),
    });
  }
  const open = async (): Promise<void> => {
    turn.current += 1;
    const mine = turn.current;
    setPhase({ at: "opening" });
    let next: Phase;
    try {
      const opened = await callWithTimeout(ASKS_MS, "openConnectorScreen", {
        replyId: reply.id,
      });
      next = { at: "open", opened };
    } catch (error) {
      const again = !(error instanceof Refused && error.code === SCREEN_CLOSED);
      next = { again, at: "over", why: wordsOf(error) };
    }
    if (turn.current === mine) {
      setPhase(next);
    }
  };
  const close = (): void => {
    turn.current += 1;
    setPhase(CLOSED);
  };
  if (lost && phase.at === "closed") {
    return null;
  }
  const mayOpen = !lost && (phase.at !== "over" || phase.again);
  return (
    <section aria-labelledby={title} className="cscreen">
      <header className="cscreen__head">
        <Icon name="grid" size={14} />
        <h3 id={title}>{L("ui.connectorScreen.title", { service })}</h3>
        <span className="grow" />
        {(on || mayOpen) && (
          <button
            aria-expanded={on}
            className="btn btn--sm"
            onClick={() => {
              if (on) {
                close();
              } else {
                void open();
              }
            }}
            ref={button}
            type="button"
          >
            {on && L("ui.connectorScreen.close")}
            {!on &&
              L(
                phase.at === "over"
                  ? "ui.connectorScreen.again"
                  : "ui.connectorScreen.open"
              )}
          </button>
        )}
      </header>
      {phase.at === "open" && (
        <>
          <p className="cscreen__from">
            {L("ui.connectorScreen.from", { service })}
          </p>
          <Frame
            key={phase.opened.page}
            onEnd={(why, again = false) => {
              turn.current += 1;
              setPhase({ again, at: "over", why });
            }}
            onLeave={() => {
              button.current?.focus();
            }}
            onUnsure={() => {
              setLostAfter({
                id: last?.id,
                over:
                  last !== undefined &&
                  last.status !== "unknown" &&
                  !standsAs(last, service).waits,
              });
            }}
            opened={phase.opened}
            reply={reply}
            service={service}
          />
        </>
      )}
      {/* Here from the start: a screen reader says what changes in it. */}
      <p className="cscreen__state" role="status">
        {phase.at === "opening" && L("ui.connectorScreen.opening")}
        {phase.at === "over" && (
          <>
            {phase.why} {L("ui.connectorScreen.textStays")}
          </>
        )}
      </p>
      <Asked
        // How that one ended would read as the end of the lost one.
        proposal={isLost && lostAfter.over ? undefined : last}
        service={service}
        unsure={isLost}
      />
    </section>
  );
}

export function ConnectorScreen({ message }: { message: Message }): ReactNode {
  const reply = useReplyOf(message);
  const listed = useRepliesRead(message.conversationId);
  const [known, setKnown] = useState<{
    reply: AgentReplyView;
    service: string;
  }>();
  // Replies are forgotten while they are read again. Until they come, the card
  // is the one that was there. Once they came without it, it is over.
  if (reply !== undefined && reply !== known?.reply) {
    const service = reply.screen?.service ?? known?.service;
    if (service !== undefined) {
      setKnown({ reply, service });
    }
  }
  return known === undefined ? null : (
    <Card
      key={known.reply.id}
      lost={known.reply.screen === undefined || (reply === undefined && listed)}
      reply={known.reply}
      service={known.service}
    />
  );
}
