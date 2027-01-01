// On PostgreSQL, an agent's answer from the moment it is asked, at the end of the conversation or of the thread where
// it will be: whose it is, its words while they are written, what the agent is doing, for how long, and Stop. The
// message takes its place once it is written (docs/postgres-agents.md). One for a thread that isn't open shows in the
// conversation without its words, with the way there. Only whoever asked has it.
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import type { AgentReplyView, ReplyStep } from "../../../shared/agents";
import { L } from "../../../shared/lang";
import type { Message } from "../../../shared/types";
import {
  directReply,
  useAgentAccess,
  useAgentReplies,
  writing,
} from "../postgres-agents";
import { isRepeat } from "../repeat-click";
import { call } from "../rpc";
import { serves } from "../served";
import { attachedTo, openThread, toast, useStore } from "../store";
import { useVisibleClock } from "../visible-clock";
import { message as errorMessage } from "./Invite";
import { RoutineSteps, useStepsOf } from "./RoutineSteps";
import { AgentAvatar, duration, Icon } from "./ui";

// What it reads, runs or writes: beside the agent's name, and in a sentence with it, for a screen reader.
const STEPS: Record<Exclude<ReplyStep["kind"], "service">, [string, string]> = {
  computer: ["ui.replyRows.computer", "ui.postgresAgents.stepComputer"],
  documents: ["ui.replyRows.documents", "ui.postgresAgents.stepDocuments"],
  file: ["ui.replyRows.file", "ui.postgresAgents.stepFile"],
  memories: ["ui.replyRows.memories", "ui.postgresAgents.stepMemories"],
  search: ["ui.replyRows.search", "ui.postgresAgents.stepSearch"],
  skills: ["ui.replyRows.skills", "ui.postgresAgents.stepSkills"],
  threads: ["ui.replyRows.threads", "ui.postgresAgents.stepThreads"],
  web: ["ui.replyRows.web", "ui.postgresAgents.stepWeb"],
  wiki: ["ui.replyRows.wiki", "ui.postgresAgents.stepWiki"],
};

function doing(reply: AgentReplyView, place: "row" | "card"): [string, string] {
  const { picked, status, step } = reply;
  // Whose answer it is isn't known yet.
  if (picked === "choosing") {
    return ["ui.replyRows.choosing", "ui.channelAnswers.choosing"];
  }
  // The short row says why it may have nothing to add. The card shows its progress.
  if (place === "row" && picked !== undefined) {
    return ["ui.replyRows.considering", "ui.channelAnswers.considering"];
  }
  if (status === "pending") {
    return ["ui.replyRows.queued", "ui.postgresAgents.queued"];
  }
  if (step?.kind === "service") {
    return ["ui.replyRows.service", "ui.postgresAgents.stepService"];
  }
  if (writing(reply)) {
    return ["ui.replyRows.writing", "ui.postgresAgents.writing"];
  }
  // A page open since before an update may not know the step: it is thinking.
  return step !== undefined && Object.hasOwn(STEPS, step.kind)
    ? STEPS[step.kind]
    : ["ui.conversation.thinking", "ui.postgresAgents.writing"];
}

// The one someone last asked to stop. The second click of a double click may fall on another that came to its place, and
// does nothing there. On this one it asks again, as when the server refused the first.
let lastAsked: string | undefined;

function StopReply({ id }: { id: string }): ReactNode {
  const [asking, setAsking] = useState(false);
  // Until the server's news, nothing else changes.
  const stop = async (): Promise<void> => {
    setAsking(true);
    try {
      await call("cancelAgentReply", { id });
    } catch (error) {
      toast(errorMessage(error));
    }
    setAsking(false);
  };
  return (
    <button
      aria-label={L("ui.postgresAgents.cancelReply")}
      className="btn btn--xs btn--ghost"
      disabled={asking}
      onClick={(event) => {
        if (lastAsked === id || !isRepeat(event)) {
          lastAsked = id;
          void stop();
        }
      }}
      type="button"
    >
      <Icon name="stop" size={11} /> {L("ui.conversation.stop")}
    </button>
  );
}

function ReplyDirection({ reply }: { reply: AgentReplyView }): ReactNode {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  if (reply.steer?.available !== true) {
    return null;
  }
  const submit = async (): Promise<void> => {
    if (busy || !text.trim()) {
      return;
    }
    setBusy(true);
    setProblem("");
    const result = await directReply(reply, text.trim());
    if (!live.current || result === "gone") {
      return;
    }
    setBusy(false);
    if (result === "sent") {
      setText("");
      setOpen(false);
    } else {
      setProblem(
        typeof result === "string"
          ? L("ui.conversation.directionUnconfirmed")
          : result.refused
      );
    }
  };
  return (
    <div className="steps__steer">
      <button
        aria-expanded={open}
        className="btn btn--xs btn--ghost"
        onClick={() => {
          setOpen(!open);
        }}
        type="button"
      >
        {L("ui.conversation.steer")}
      </button>
      {open && (
        <form
          className="steps__steer-note"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <textarea
            aria-label={L("ui.conversation.instructionsForTheCurrent")}
            disabled={busy}
            maxLength={1000}
            onChange={(event) => {
              setText(event.target.value);
            }}
            rows={2}
            value={text}
          />
          <button
            className="btn btn--primary btn--xs"
            disabled={busy || !text.trim()}
            type="submit"
          >
            {L("ui.conversation.steer")}
          </button>
          {problem && <span role="status">{problem}</span>}
        </form>
      )}
    </div>
  );
}

function ReplyRow({
  elsewhere,
  reply,
  words,
}: {
  // The thread it answers in, when that isn't here.
  elsewhere: string | undefined;
  reply: AgentReplyView;
  words: (text: string) => ReactNode;
}): ReactNode {
  // While the AI chooses, the reply holds one of those it may choose: neither its face nor its name says anything yet.
  const choosing = reply.picked === "choosing";
  const agent = useStore((s) =>
    choosing ? undefined : s.agents.find((a) => a.id === reply.agentId)
  );
  const waited = useVisibleClock(true) - reply.createdAt;
  const name = agent?.name ?? L("ui.postgresAgents.theAgent");
  const service = reply.step?.kind === "service" ? reply.step.name : "";
  const [short, sentence] = doing(reply, "row");
  return (
    <article aria-busy={writing(reply)} className="msg msg--agent">
      <div className="msg__gutter">
        {agent !== undefined && (
          <AgentAvatar
            agent={agent}
            busy={reply.status === "running"}
            size={34}
          />
        )}
      </div>
      <div className="msg__body">
        {!choosing && (
          <div className="msg__head">
            <span className="msg__author">{name}</span>
          </div>
        )}
        <p className="sr-only" role="status">
          {L(sentence, { name, service })}
        </p>
        {elsewhere === undefined && writing(reply) && (
          <div className="md md--read">{words(reply.draft ?? "")}</div>
        )}
        <div className="steps__live">
          <span aria-hidden="true" className="steps__pulse" />
          <span aria-hidden="true" className="steps__now shimmer">
            {L(short, { service })}
          </span>
          {waited >= 1000 && (
            <span className="steps__elapsed">{duration(waited)}</span>
          )}
          {serves("cancelAgentReply") && <StopReply id={reply.id} />}
          {elsewhere !== undefined && (
            <button
              className="btn btn--xs btn--ghost"
              onClick={() => {
                openThread(elsewhere);
              }}
              type="button"
            >
              <Icon name="thread" size={11} /> {L("ui.conversation.viewThread")}
            </button>
          )}
        </div>
      </div>
      <ReplyDirection reply={reply} />
    </article>
  );
}

const workKey = (r: AgentReplyView): string => r.work?.batch ?? r.requestId;

function replyHere(
  { threadId }: AgentReplyView,
  rootId: string | undefined,
  threadOpen: string | undefined
): boolean {
  return rootId === undefined
    ? threadId === undefined || threadId !== threadOpen
    : threadId === rootId;
}

const going = (r: AgentReplyView): boolean =>
  r.status === "pending" || r.status === "running";

function current(reply: AgentReplyView): string {
  if (reply.status === "done") {
    return L("ui.workDrawer.done");
  }
  if (reply.status === "cancelled") {
    return L("ui.workDrawer.stopped");
  }
  if (!going(reply)) {
    return reply.reason === "interrupted"
      ? L("ui.executions.interrupted")
      : L("ui.work.didNotFinish");
  }
  return L(doing(reply, "card")[0], {
    service: reply.step?.kind === "service" ? reply.step.name : "",
  });
}

function stageName(kind: ReplyStep["kind"]): string {
  if (kind === "service") {
    return L("ui.replyRows.service", {
      service: L("ui.routineSources.services"),
    });
  }
  return Object.hasOwn(STEPS, kind)
    ? L(STEPS[kind][0])
    : L("ui.conversation.thinking");
}

type FileCard = (props: { id: string }) => ReactNode;

function WorkDetails({
  File,
  reply,
  now,
}: {
  File: FileCard | undefined;
  reply: AgentReplyView;
  now: number;
}): ReactNode {
  const files = useStore((s) =>
    reply.answerId === undefined ? [] : attachedTo(s, reply.answerId)
  );
  const name = useStore(
    (s) => s.agents.find((a) => a.id === reply.agentId)?.name
  );
  const stages = [
    { at: reply.createdAt, kinds: [] },
    ...(reply.work?.stages ?? []),
  ];
  const end = reply.finishedAt ?? now;
  return (
    <section>
      {reply.work?.batch !== undefined && (
        <p className="reply-work__request">{reply.work.requestText}</p>
      )}
      <strong>{name ?? L("ui.postgresAgents.theAgent")}</strong>
      <ol>
        {stages.map(({ at, kinds }, i) => (
          <li key={`${at}-${kinds.join("-")}`}>
            <span>
              {kinds.map(stageName).join(" · ") ||
                L("ui.conversation.thinking")}
            </span>
            <span className="steps__elapsed">
              {duration(Math.max(0, (stages[i + 1]?.at ?? end) - at))}
            </span>
          </li>
        ))}
      </ol>
      {File && files.length > 0 && (
        <div className="artifacts">
          {files.map((a) => (
            <File key={a.id} id={a.id} />
          ))}
        </div>
      )}
    </section>
  );
}

function WorkCard({
  File,
  crew,
  now,
  showLinks,
  words,
}: {
  File: FileCard | undefined;
  crew: AgentReplyView[];
  now: number;
  showLinks?: boolean;
  words?: (text: string) => ReactNode;
}): ReactNode {
  const [expanded, setExpanded] = useState(false);
  const agents = useStore((s) => s.agents);
  const start = Math.min(...crew.map((r) => r.createdAt));
  const end = Math.max(...crew.map((r) => r.finishedAt ?? now));
  return (
    <article className="reply-work">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => {
          setExpanded(!expanded);
        }}
      >
        <Icon name={expanded ? "caret" : "chevron"} size={14} />
        <strong>{L("ui.work.work")}</strong>
        <span className="steps__elapsed">
          {duration(Math.max(0, end - start))}
        </span>
      </button>
      {crew.map((r) => {
        const elsewhere = showLinks === true ? r.threadId : undefined;
        const agent = agents.find((a) => a.id === r.agentId);
        return (
          <div key={r.id}>
            {r.work?.requestText !== undefined && (
              <p className="reply-work__request">{r.work.requestText}</p>
            )}
            <div className="reply-work__person">
              {agent && <AgentAvatar agent={agent} busy={going(r)} size={24} />}
              <span>
                <strong>
                  {agent?.name ?? L("ui.postgresAgents.theAgent")}
                </strong>{" "}
                · {current(r)}
              </span>
              {going(r) && serves("cancelAgentReply") && (
                <StopReply id={r.id} />
              )}
            </div>
            <ReplyDirection reply={r} />
            {elsewhere !== undefined && (
              <button
                type="button"
                className="btn btn--xs btn--ghost"
                onClick={() => {
                  openThread(elsewhere);
                }}
              >
                {L("ui.conversation.viewThread")}
              </button>
            )}
            {going(r) &&
              elsewhere === undefined &&
              r.draft !== undefined &&
              words && <div className="md md--read">{words(r.draft)}</div>}
          </div>
        );
      })}
      {expanded && (
        <div className="reply-work__panel">
          {crew.map((r) => (
            <WorkDetails File={File} key={r.id} reply={r} now={now} />
          ))}
        </div>
      )}
    </article>
  );
}

// As soon as every participant ends, the same request has its history under
// its message. The card owns no copy of replies or attachments. A routine's run
// has its steps there instead, for everyone who reads it and from its start.
export function FinishedWork({
  File,
  message,
  rootId,
  threadOpen,
}: {
  File: FileCard;
  message: Pick<
    Message,
    "at" | "author" | "conversationId" | "deletedAt" | "id"
  >;
  rootId?: string | undefined;
  threadOpen?: string | undefined;
}): ReactNode {
  const routine = useStepsOf(message);
  const replies = useAgentReplies(message.conversationId);
  if (routine !== undefined) {
    return <RoutineSteps request={message} routine={routine} />;
  }
  const crew = replies.filter(
    (r) => r.requestId === message.id && r.work !== undefined
  );
  if (
    message.deletedAt !== undefined ||
    !crew.length ||
    crew.some((r) => going(r) || r.finishedAt === undefined)
  ) {
    return null;
  }
  const covered = crew.every((r) => replyHere(r, rootId, threadOpen));
  if (
    covered &&
    crew.some(
      (r) =>
        r.work?.batch !== undefined &&
        replies.some(
          (other) =>
            workKey(other) === workKey(r) &&
            going(other) &&
            replyHere(other, rootId, threadOpen)
        )
    )
  ) {
    return null;
  }
  return <WorkCard File={File} crew={crew} now={0} />;
}

const asWritten = (text: string): ReactNode => text;

export function ReplyRows({
  File,
  conversationId,
  rootId,
  threadOpen,
  threads = false,
  words = asWritten,
}: {
  File?: FileCard;
  conversationId: string;
  // Of the thread this list is of; none, the conversation's own.
  rootId?: string | undefined;
  // The thread on screen beside it, which shows its own.
  threadOpen?: string | undefined;
  // Whether answers in threads stay in them, rather than in the conversation's order.
  threads?: boolean;
  // How the words of an answer show while it is written.
  words?: (text: string) => ReactNode;
}): ReactNode {
  const access = useAgentAccess();
  const replies = useAgentReplies(conversationId);
  const paused = useStore((s) => s.settings.paused === true);
  const now = useVisibleClock(replies.some(going));
  if (access === null) {
    return null;
  }
  const here = (reply: AgentReplyView): boolean =>
    replyHere(reply, rootId, threadOpen);
  // The latest comes first from the server, and last in a conversation.
  const open =
    access.service === "available" && !paused
      ? replies.filter((r) => going(r) && here(r)).toReversed()
      : [];
  const cards = new Set<string>();
  const rows = open.map((r) => {
    const elsewhere = threads && rootId === undefined ? r.threadId : undefined;
    if (!r.work || now < r.work.showAt) {
      return (
        <ReplyRow elsewhere={elsewhere} key={r.id} reply={r} words={words} />
      );
    }
    const group = workKey(r);
    if (cards.has(group)) {
      return null;
    }
    cards.add(group);
    const crew = replies.filter(
      (other) =>
        other.work !== undefined && here(other) && workKey(other) === group
    );
    return (
      <WorkCard
        File={File}
        crew={crew}
        key={group}
        showLinks={threads && rootId === undefined}
        now={now}
        words={words}
      />
    );
  });
  // Always there, even empty, to keep the last messages mounted.
  return <div className="reply-rows">{rows}</div>;
}
