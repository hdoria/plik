// "For you", for whoever decides what goes into the wiki: the changes proposed to
// it that wait (Inbox.wiki, docs/postgres-wiki-changes.md, "Who is told"). Each
// opens in the wiki, where it is read whole and decided.
import type { ReactNode } from "react";

import { L } from "../../../shared/lang";
import type { InboxWikiChange } from "../../../shared/types";
import { navigate, useStore } from "../store";
import { Place, useLeaving } from "./agent-answer";
import { useDismissal } from "./NearRow";
import { time } from "./ui";

const says = ({ more, pages }: InboxWikiChange): string => {
  const titles = pages.join(", ");
  return more === undefined
    ? titles
    : L("ui.wikiWaiting.pages", { more, pages: titles });
};

const Row = ({ change }: { change: InboxWikiChange }): ReactNode => {
  const row = useLeaving();
  const { at, conflict, id, source } = change;
  const about = [
    ...(conflict === true ? [L("ui.wiki.pageChangedSince")] : []),
    ...(source === undefined ? [] : [L("ui.wikiWaiting.from", { source })]),
    time(at),
  ];
  return (
    <li className="to-read" ref={row}>
      <button
        className="to-read__open"
        onClick={() => {
          navigate({ change: id, kind: "wiki", tab: "pending" });
        }}
        type="button"
      >
        <span className="limits-near__what">{says(change)}</span>
        <span className="to-read__who muted small">{about.join(" · ")}</span>
      </button>
    </li>
  );
};

// Leaves too, once the ones that still wait are all listed.
const Others = ({ count }: { count: number }): ReactNode => {
  const link = useLeaving();
  return (
    <button
      className="to-read__open"
      onClick={() => {
        navigate({ kind: "wiki", tab: "pending" });
      }}
      ref={link}
      type="button"
    >
      <span className="link small">
        {L("ui.wikiWaiting.others", { count })}
      </span>
    </button>
  );
};

export const WikiWaiting = (): ReactNode => {
  const waiting = useStore((s) => s.inbox.wiki);
  const { stays } = useDismissal(waiting !== undefined);
  if (!stays) {
    return null;
  }
  const others =
    waiting === undefined ? 0 : waiting.total - waiting.newest.length;
  return (
    <Place name={L("ui.wiki.wiki")}>
      {waiting !== undefined && (
        <>
          <div className="caps-title">
            {L("ui.wikiWaiting.title", { count: waiting.total })}
          </div>
          <ul className="to-read__list">
            {waiting.newest.map((change) => (
              <Row change={change} key={change.id} />
            ))}
          </ul>
          {others > 0 && <Others count={others} />}
        </>
      )}
    </Place>
  );
};
