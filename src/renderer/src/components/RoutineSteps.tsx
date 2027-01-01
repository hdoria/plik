// The steps of one run of a routine, under its request in the conversation (docs/postgres-reply-work.md, "The steps of a
// routine's run"). Closed until someone opens them, and only then asked of the server, which answers for what this
// person may read now. Everyone who reads the run has them, so they say kinds and how each went, never names.
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useState,
} from "react";
import type { ReactNode } from "react";

import type { ReplyStep } from "../../../shared/agents";
import { L, locale } from "../../../shared/lang";
import type {
  RoutineStep,
  RoutineSteps as Steps,
} from "../../../shared/routine-steps";
import type { Message, Routine } from "../../../shared/types";
import { useAgentReplies } from "../postgres-agents";
import { call } from "../rpc";
import { onPostgres, serves } from "../served";
import { messagesIn, navigate, useStore } from "../store";
import { useReadAgain } from "../use-read-again";
import { NoAnswerCame, Place } from "./agent-answer";
import { duration, Icon, time } from "./ui";

import "../routine-steps.css";

// How often a run that goes on is asked about again. Only whoever it is for hears of each step as it comes.
const AGAIN_MS = 10_000;

const KINDS: Record<ReplyStep["kind"], string> = {
  computer: "ui.routineSteps.computer",
  documents: "ui.routineSteps.documents",
  file: "ui.routineSteps.file",
  memories: "ui.routineSteps.memories",
  search: "ui.routineSteps.search",
  service: "ui.routineSteps.service",
  skills: "ui.routineSteps.skills",
  threads: "ui.routineSteps.threads",
  web: "ui.routineSteps.web",
  wiki: "ui.routineSteps.wiki",
};

const WENT: Record<string, string> = {
  done: "ui.routineSteps.done",
  failed: "ui.routineSteps.failed",
  partly: "ui.routineSteps.partly",
  stopped: "ui.routineSteps.stoppedStep",
  working: "ui.routineSteps.working",
};
const DECIDED: Record<string, string> = {
  approved: "ui.routineSteps.approvalApproved",
  closed: "ui.routineSteps.approvalClosed",
  refused: "ui.routineSteps.approvalRefused",
  waiting: "ui.routineSteps.approvalWaiting",
};
const ENDED: Record<string, string> = {
  answered: "ui.routineSteps.answered",
  failed: "ui.routineSteps.endFailed",
  interrupted: "ui.routineSteps.interrupted",
  quiet: "ui.routineSteps.quiet",
  stopped: "ui.routineSteps.stopped",
};

// A page open since before an update may not know the word: it says what it knows, and no more.
const worded = (words: Record<string, string>, word?: string): string =>
  word !== undefined && Object.hasOwn(words, word) ? L(words[word] ?? "") : "";

const kindsOf = (kinds: string[]): string =>
  kinds
    .map((kind) => worded(KINDS, kind) || L("ui.routineSteps.other"))
    .join(" · ") || L("ui.routineSteps.other");

// What happened, and how it went.
const said = (step: RoutineStep): [title: string, went: string] => {
  if (step.what === "start") {
    const waits = step.state === "waiting";
    return [L(waits ? "ui.routineSteps.waits" : "ui.routineSteps.started"), ""];
  }
  if (step.what === "work") {
    return [kindsOf(step.kinds), worded(WENT, step.state)];
  }
  if (step.what === "approval") {
    return [
      L("ui.routineSteps.approval"),
      step.state === undefined
        ? L("ui.routineSteps.approvalTheirs")
        : worded(DECIDED, step.state),
    ];
  }
  return [worded(ENDED, step.state) || L("ui.routineSteps.other"), ""];
};

// The hour of each step, and its day only when it isn't the request's, which is over the list.
const clock = (at: number, asked: number): string => {
  const step = new Date(at);
  const hour = step.toLocaleTimeString(locale(), {
    hour: "2-digit",
    minute: "2-digit",
  });
  return step.toDateString() === new Date(asked).toDateString()
    ? hour
    : `${step.toLocaleDateString(locale(), { day: "2-digit", month: "short" })} · ${hour}`;
};

const BAD = new Set<string | undefined>(["failed", "interrupted", "partly"]);

// The card where they decide is over the conversation's field. With the thread over it, as on a phone, or in another
// place, it is in "For you" too.
const openApproval = (requestId: string): void => {
  const card = [
    ...document.querySelectorAll<HTMLElement>("[data-request]"),
  ].find((one) => one.dataset.request === requestId);
  if (card === undefined || card.offsetParent === null) {
    navigate({ kind: "approvals" });
    return;
  }
  card.scrollIntoView({ block: "nearest" });
  card.focus({ preventScroll: true });
};

const Row = ({
  next,
  request,
  step,
}: {
  next: number | undefined;
  request: Pick<Message, "at" | "id">;
  step: RoutineStep;
}): ReactNode => {
  const [title, went] = said(step);
  const { at, state, what } = step;
  return (
    <li className={BAD.has(state) ? "is-bad" : undefined}>
      <time dateTime={new Date(at).toISOString()}>{clock(at, request.at)}</time>
      <span className="routine-steps__what">
        <span>{title}</span>
        {went && <span className="routine-steps__went">{went}</span>}
        {what === "approval" &&
          state === "waiting" &&
          serves("decideApproval") && (
            <button
              className="btn btn--xs"
              onClick={() => {
                openApproval(request.id);
              }}
              type="button"
            >
              {L("ui.routineSteps.openApproval")}
            </button>
          )}
      </span>
      {what === "work" && next !== undefined && (
        <span className="steps__elapsed">
          {duration(Math.max(0, next - at))}
        </span>
      )}
    </li>
  );
};

const List = ({
  request,
  told: { going, recorded, steps },
}: {
  request: Pick<Message, "at" | "id">;
  told: Steps;
}): ReactNode => {
  const worked = steps.some(({ what }) => what === "work");
  return (
    <>
      {!worked && !going && (
        <p className="muted small">
          {L(
            recorded ? "ui.routineSteps.nothing" : "ui.routineSteps.unrecorded"
          )}
        </p>
      )}
      <ol>
        {steps.map((step, i) => (
          <Row
            // oxlint-disable-next-line react/no-array-index-key -- steps only join at the end, and two may have the same time
            key={i}
            next={steps[i + 1]?.at}
            request={request}
            step={step}
          />
        ))}
      </ol>
    </>
  );
};

const Opened = ({
  id,
  name,
  request,
  routine,
}: {
  id: string;
  name: string;
  request: Pick<Message, "at" | "conversationId" | "id">;
  routine: Routine;
}): ReactNode => {
  const { conversationId, id: requestId } = request;
  const read = useCallback(
    async () => await call("routineSteps", { requestId }),
    [requestId]
  );
  // What says that the last answer is old: the list of routines comes anew when one of them, or who reads or answers,
  // changes; an answer to this run came or went; and, for whoever it is for, each thing its agent does.
  const agents = useStore((s) => s.agents);
  const answers = useStore(
    (s) =>
      messagesIn(s, conversationId).filter((m) => m.threadId === requestId)
        .length
  );
  const mine = useAgentReplies(conversationId)
    .filter((r) => r.requestId === requestId)
    .map((r) => [r.id, r.status, r.step?.kind, r.proposal?.status].join(" "))
    .join("|");
  const when = useMemo(
    () => ({ agents, answers, mine, routine }),
    [agents, answers, mine, routine]
  );
  const { found, retry, said: failed, shown, times } = useReadAgain(read, when);
  // One question for each answer: the next waits for the last, however long it takes, and for the page to be seen.
  const going = found?.going === true;
  const askAgain = useEffectEvent(retry);
  useEffect(() => {
    const timer = going
      ? setInterval(() => {
          if (!document.hidden) {
            clearInterval(timer);
            askAgain();
          }
        }, AGAIN_MS)
      : undefined;
    return () => {
      clearInterval(timer);
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- each answer starts the wait anew
  }, [going, shown]);
  return (
    <div id={id}>
      <Place className="routine-steps__panel" name={name}>
        {/* A list from before says nothing once the server can't be asked, or says that it is no longer theirs. */}
        {!failed && found === undefined && (
          <p className="muted small" role="status">
            {L("ui.workspaceManager.loading")}
          </p>
        )}
        {!failed && found !== undefined && (
          <List request={request} told={found} />
        )}
        {failed && <NoAnswerCame lost={times} onRetry={retry} />}
      </Place>
    </div>
  );
};

const Toggle = ({
  request,
  routine,
}: {
  request: Pick<Message, "at" | "conversationId" | "id">;
  routine: Routine;
}): ReactNode => {
  const [open, setOpen] = useState(false);
  const id = useId();
  const name = L("ui.routineSteps.ofRun", { time: time(request.at) });
  return (
    <div className="routine-steps">
      <button
        aria-controls={open ? id : undefined}
        aria-expanded={open}
        aria-label={name}
        className="btn btn--xs btn--ghost"
        onClick={() => {
          setOpen(!open);
        }}
        type="button"
      >
        <Icon name={open ? "caret" : "chevron"} size={12} />{" "}
        {L("ui.routineSteps.title")}
      </button>
      {open && (
        <Opened id={id} name={name} request={request} routine={routine} />
      )}
    </div>
  );
};

// The routine of a request whose steps this server tells, and only while this person sees it. Otherwise nothing here
// takes the place of the card that whoever asked already has (FinishedWork).
export const useStepsOf = ({
  author,
  deletedAt,
}: Pick<Message, "author" | "deletedAt">): Routine | undefined =>
  useStore((s) =>
    author.kind === "routine" &&
    deletedAt === undefined &&
    onPostgres() &&
    serves("routineSteps")
      ? s.routines.find((r) => r.id === author.id)
      : undefined
  );

// Another run starts anew, and an answer about this one never reaches it.
export const RoutineSteps = ({
  request,
  routine,
}: {
  request: Pick<Message, "at" | "conversationId" | "id">;
  routine: Routine;
}): ReactNode => (
  <Toggle key={request.id} request={request} routine={routine} />
);
