// "For you", the person's day: what is under way, what ended today and what
// ended in the days before (src/shared/day-work.ts). What waits on them is above
// it, in sections of its own (InboxPage in Pages.tsx), and never here. Opening a
// line goes to its conversation or its board, and marks nothing by itself.
import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import { DAY_RECENT } from "../../../shared/day-work";
import type {
  DayCard,
  DayGroup,
  DayPart,
  DayRequest,
  DayState,
  DayWork,
} from "../../../shared/day-work";
import { L, locale } from "../../../shared/lang";
import { DayReader, onDayNews } from "../day-work";
import type { DayView } from "../day-work";
import { callWithTimeout } from "../rpc";
import { onPostgres, serves } from "../served";
import { agentById, conversationTitle, navigate, useStore } from "../store";
import type { State } from "../store";
import { NoAnswerCame, Place, useLeaving } from "./agent-answer";
import { openMessage } from "./InboxNotices";
import { time } from "./ui";

// A read with no answer by then is lost.
const LONGEST = 30_000;

const STATE = {
  done: "ui.dayWork.done",
  failed: "ui.dayWork.failed",
  queued: "ui.dayWork.queued",
  stopped: "ui.dayWork.stopped",
  working: "ui.dayWork.working",
} as const satisfies Record<DayState, string>;

const MISSING = {
  asked: "ui.dayWork.missingAsked",
  cards: "ui.dayWork.missingCards",
  ended: "ui.dayWork.missingEnded",
} as const satisfies Record<DayPart, string>;

// What waits on their decision, by what it is of.
const waitingOn = ({ inbox }: State): string =>
  [
    ...inbox.questions.map(({ id }) => id),
    ...(inbox.toolProposals ?? []).map(({ proposal }) => proposal.id),
  ].join(" ");

const useDayWork = (): DayView & { retry: () => void } => {
  const down = useStore((s) => s.coreDown);
  const waiting = useStore(waitingOn);
  const [view, setView] = useState<DayView>({ lost: 0 });
  const reader = useRef<DayReader>(undefined);
  useEffect(() => {
    const mine = new DayReader(
      async () => await callWithTimeout(LONGEST, "dayWork"),
      setView
    );
    const off = onDayNews((news) => {
      mine.heard(news);
    });
    reader.current = mine;
    return () => {
      off();
      mine.stop();
    };
  }, []);
  useEffect(() => {
    // Access may have changed while the line was down.
    if (!down) {
      reader.current?.heard("access");
    }
  }, [down]);
  useEffect(() => {
    reader.current?.waits(waiting);
  }, [waiting]);
  return {
    ...view,
    retry: () => {
      reader.current?.ask();
    },
  };
};

// What is in a conversation the page still has, by an agent it still has. One
// that was taken away goes at once, before the next read that won't bring it. The
// page doesn't know of which teams they are: DayReader lets go of the cards.
const useHere = (): ((group: DayGroup<DayRequest>) => DayRequest[]) => {
  const conversations = useStore((s) => s.conversations);
  const agents = useStore((s) => s.agents);
  const places = new Set(
    conversations.filter((c) => c.archived !== true).map((c) => c.id)
  );
  const team = new Set(agents.map((a) => a.id));
  return ({ items }) =>
    items.filter(
      (work) =>
        places.has(work.conversationId) &&
        work.agents.some((id) => team.has(id))
    );
};

// Who and where, by the names the page has now.
const whereOf = (s: State, work: DayRequest): string => {
  const at = s.conversations.find((c) => c.id === work.conversationId);
  if (at === undefined) {
    return "";
  }
  const names = new Intl.ListFormat(locale()).format(
    work.agents.flatMap((id) => agentById(s, id)?.name ?? [])
  );
  const place = conversationTitle(s, at);
  if (at.kind === "dm") {
    return L("ui.board.dmWithName", { name: place });
  }
  return at.pair === true
    ? `${names} · ${place}`
    : L("ui.dayWork.inChannel", { channel: place, names });
};

const Row = ({
  about,
  onOpen,
  title,
}: {
  about: string;
  onOpen: () => void;
  title: string;
}): ReactNode => {
  const row = useLeaving();
  return (
    <li className="to-read" ref={row}>
      <button className="to-read__open" onClick={onOpen} type="button">
        <span className="to-read__who muted small">{about}</span>
        <span className="to-read__text">{title}</span>
      </button>
    </li>
  );
};

const Work = ({ work }: { work: DayRequest }): ReactNode => {
  const where = useStore((s) => whereOf(s, work));
  const { at, conversationId, kind, messageId, state, threadId, title } = work;
  const about = [
    ...(kind === "routine" ? [L("ui.board.routine")] : []),
    where,
    L(STATE[state]),
    time(at),
  ];
  return (
    <Row
      about={about.join(" · ")}
      onOpen={() => {
        openMessage({
          conversationId,
          id: messageId,
          ...(threadId === undefined ? {} : { threadId }),
        });
      }}
      title={title || L("ui.notices.onlyFiles")}
    />
  );
};

const Card = ({ card }: { card: DayCard }): ReactNode => (
  <Row
    about={L("ui.dayWork.onBoard", { team: card.team.name })}
    onOpen={() => {
      navigate({ card: card.id, kind: "board", team: card.team.id });
    }}
    title={card.title}
  />
);

// `none`: what it says with nothing in it. Left out for a group that only shows
// with something in it, and when it isn't known that there is nothing. `reading`:
// part of it went with a change of access, and is being read again.
const Group = ({
  children,
  count,
  more,
  none,
  reading = false,
  title,
}: {
  children: ReactNode;
  count: number;
  more: boolean;
  none: string | undefined;
  reading?: boolean;
  title: string;
}): ReactNode => {
  const id = useId();
  if (count === 0 && none === undefined && !reading) {
    return null;
  }
  return (
    <section aria-labelledby={id}>
      <div className="caps-title" id={id}>
        {title}
      </div>
      {count > 0 && <ul className="to-read__list">{children}</ul>}
      {count === 0 && !reading && <p className="muted small">{none}</p>}
      {more && <p className="muted small">{L("ui.dayWork.more", { count })}</p>}
      {reading && (
        <p className="muted small">{L("ui.workspaceManager.loading")}</p>
      )}
    </section>
  );
};

// Nothing left to count of what is being read again isn't none of it, as in the
// apps: "…", and never 0.
const counted = (count: number, reading: boolean): number | string =>
  count === 0 && reading ? "…" : count;

const requests = (works: DayRequest[]): ReactNode =>
  works.map((work) => <Work key={work.id} work={work} />);

const Groups = ({
  day,
  unsure,
}: {
  day: DayWork;
  unsure: boolean;
}): ReactNode => {
  const here = useHere();
  const missing = new Set(day.missing);
  const underway = here(day.underway);
  const today = here(day.today);
  const earlier = here(day.earlier);
  const cards = day.cards.items;
  const doing = underway.length + cards.length;
  const unknown = missing.has("asked") || missing.has("cards");
  return (
    <>
      <Group
        count={doing}
        more={day.underway.more === true || day.cards.more === true}
        none={unknown ? undefined : L("ui.dayWork.noneUnderway")}
        reading={unsure}
        title={L("ui.dayWork.underway", { count: counted(doing, unsure) })}
      >
        {requests(underway)}
        {cards.map((card) => (
          <Card card={card} key={card.id} />
        ))}
      </Group>
      <Group
        count={today.length}
        more={day.today.more === true}
        none={missing.has("ended") ? undefined : L("ui.dayWork.noneToday")}
        reading={unsure && today.length === 0}
        title={L("ui.dayWork.today", { count: counted(today.length, unsure) })}
      >
        {requests(today)}
      </Group>
      <Group
        count={earlier.length}
        more={day.earlier.more === true}
        none={undefined}
        title={L("ui.dayWork.earlier", {
          count: earlier.length,
          days: DAY_RECENT,
        })}
      >
        {requests(earlier)}
      </Group>
    </>
  );
};

const Day = (): ReactNode => {
  const { day, lost, retry, unsure = false } = useDayWork();
  const words = (day?.missing ?? []).map((part) => L(MISSING[part])).join(" ");
  const old =
    day === undefined ? L("ui.dayWork.failedAll") : L("ui.dayWork.old");
  return (
    <Place name={L("ui.dayWork.name")}>
      {lost > 0 && (
        <NoAnswerCame
          className="note note--error to-read__lost"
          lost={lost}
          onRetry={retry}
          text={words || old}
        />
      )}
      {lost === 0 && day === undefined && (
        <p className="muted small">{L("ui.workspaceManager.loading")}</p>
      )}
      {day !== undefined && <Groups day={day} unsure={unsure} />}
    </Place>
  );
};

// Someone else on the same page starts with nothing of who was here before. An
// older server has no day to tell, and the page is as it was.
export const showsDay = (): boolean => onPostgres() && serves("dayWork");

export const DayToday = (): ReactNode => {
  const you = useStore((s) => s.you);
  return showsDay() ? <Day key={you} /> : null;
};
