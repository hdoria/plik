// Under an agent's answer, on PostgreSQL: the interface a connected service
// offered with what was read there, a form or a diagram (docs/adr/0011). Only
// whoever asked has it, and it opens when they say so. The page is the
// service's: it runs in a frame that reaches nothing
// (../../../shared/connector-screen.ts), and what it asks for is heard by
// ScreenHost. A change is approved on the card over the field, which is the
// app's own. The answer's text stays above whatever happens here.
import { useEffect, useId, useRef, useState } from "react";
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
import { useReplyOf } from "../postgres-agents";
import { call } from "../rpc";
import { Refused } from "../rpc-errors";
import { useDark } from "../skin";
import { Icon } from "./ui";

import "../connector-screen.css";

const LEAST_HEIGHT = 80;

const wordsOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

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

const TYPING_MS = 1000;

// The page may take the keyboard by itself, and what somebody was writing in
// the conversation would go to the service. Only whoever goes there has it
// there: with the pointer, or with Tab.
function useOwnKeyboard(frame: RefObject<HTMLIFrameElement | null>): void {
  useEffect(() => {
    const page = frame.current;
    let last = document.activeElement;
    let over = false;
    let entered = Number.NEGATIVE_INFINITY;
    let typed = Number.NEGATIVE_INFINITY;
    let tabbed = Number.NEGATIVE_INFINITY;
    const ours = new AbortController();
    const { signal } = ours;
    page?.addEventListener(
      "pointerenter",
      () => {
        over = true;
        entered = performance.now();
      },
      { signal }
    );
    page?.addEventListener(
      "pointerleave",
      () => {
        over = false;
      },
      { signal }
    );
    const focused = (): void => {
      if (document.activeElement !== page) {
        last = document.activeElement;
      }
    };
    document.addEventListener("focusin", focused, { signal });
    document.addEventListener(
      "keydown",
      (e) => {
        if (e.key === "Tab") {
          tabbed = performance.now();
        } else {
          typed = performance.now();
        }
      },
      { capture: true, signal }
    );
    window.addEventListener(
      "blur",
      () => {
        const now = performance.now();
        // Going there after the last key is no longer writing here.
        const typing = typed > entered && now - typed < TYPING_MS;
        // With a finger there is nothing over it before it is touched.
        const pointed = over || window.matchMedia("(hover: none)").matches;
        if (
          document.activeElement === page &&
          now - tabbed > TYPING_MS &&
          (typing || !pointed) &&
          last instanceof HTMLElement
        ) {
          last.focus({ preventScroll: true });
        }
      },
      { signal }
    );
    return () => {
      ours.abort();
    };
  }, [frame]);
}

interface FrameProps {
  onEnd: (why: string) => void;
  onLeave: () => void;
  opened: OpenedScreen;
  reply: AgentReplyView;
  service: string;
}

function Frame({
  onEnd,
  onLeave,
  opened,
  reply,
  service,
}: FrameProps): ReactNode {
  const frame = useRef<HTMLIFrameElement>(null);
  const host = useRef<ScreenHost>(undefined);
  const loads = useRef(0);
  const dark = useDark();
  const [height, setHeight] = useState(240);
  const decided = useDecisions(reply.proposal, service);
  useOwnKeyboard(frame);
  const now = useRef({ dark, decided, onEnd, onLeave });
  useEffect(() => {
    now.current = { dark, decided, onEnd, onLeave };
  });
  useEffect(() => {
    const hears = new ScreenHost({
      ask: async (tool, args) => {
        try {
          return await call("callConnectorScreen", {
            arguments: args,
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
      decided: async (approval) => await now.current.decided(approval),
      flooded: () => {
        now.current.onEnd(L("ui.connectorScreen.flooded"));
      },
      leave: () => {
        // Only whoever is in the page goes back from it.
        if (document.activeElement === frame.current) {
          now.current.onLeave();
        }
      },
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
      welcome: () => ({
        dark: now.current.dark,
        locale: locale(),
        product: productName(),
      }),
      why: wordsOf,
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
      hears.end();
    };
  }, [opened, reply.id]);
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
        }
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
}: {
  proposal: ToolProposalView | undefined;
  service: string;
}): ReactNode {
  const stands = proposal && standsAs(proposal, service);
  return (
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
  );
}

function Card({
  reply,
  service,
}: {
  reply: AgentReplyView;
  service: string;
}): ReactNode {
  const title = useId();
  const [phase, setPhase] = useState<Phase>(CLOSED);
  const button = useRef<HTMLButtonElement>(null);
  // Closed, or opened again, before the answer came: that one is for nobody.
  const turn = useRef(0);
  const lost = reply.screen === undefined;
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
      const opened = await call("openConnectorScreen", { replyId: reply.id });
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
            onEnd={(why) => {
              turn.current += 1;
              setPhase({ again: false, at: "over", why });
            }}
            onLeave={() => {
              button.current?.focus();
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
      <Asked proposal={reply.proposal} service={service} />
    </section>
  );
}

export function ConnectorScreen({ message }: { message: Message }): ReactNode {
  const reply = useReplyOf(message);
  const [known, setKnown] = useState<{
    reply: AgentReplyView;
    service: string;
  }>();
  // Replies are forgotten while they are read again. Until they come, the card
  // is the one that was there.
  if (reply !== undefined && reply !== known?.reply) {
    const service = reply.screen?.service ?? known?.service;
    if (service !== undefined) {
      setKnown({ reply, service });
    }
  }
  return known === undefined ? null : (
    <Card key={known.reply.id} reply={known.reply} service={known.service} />
  );
}
