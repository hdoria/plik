// The search's page of results (docs/postgres-search-results.md): everything that has some words, a page at a time, with
// filters. "Go to" opens it with what was written there. The words and the filters are in the view, so they are there
// for whoever opens a result and comes back; what was found stays a while too (search-results.ts).
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { KeyboardEvent, ReactNode, RefObject } from "react";

import { L, locale } from "../../../shared/lang";
import { authorFilter, SEARCH_LIMITS } from "../../../shared/search-results";
import { isTeam } from "../../../shared/types";
import { isHeldOrComposing } from "../held-enter";
import { pressOnce } from "../held-key";
import { goesByItself } from "../keep-keyboard";
import { radioKeys } from "../radio-keys";
import type { SearchView } from "../search-address";
import {
  isBackwards,
  isLongEnough,
  keepPlace,
  placeIn,
  shown,
  useResults,
} from "../search-results";
import type { Results, Row } from "../search-results";
import { serves } from "../served";
import {
  changeSearch,
  conversationTitle,
  getState,
  navigate,
  openThread,
  personName,
  useStore,
} from "../store";
import type { State } from "../store";
import { touchScreen } from "../touch-screen";
import { Page } from "./Pages";
import { Select } from "./Select";
import { Icon } from "./ui";

import "../search-page.css";

type Kind = NonNullable<SearchView["in"]> | "messages";
type Filters = Partial<Omit<SearchView, "kind">>;

const ANY = "";
// After the last key. A day is written a digit at a time, and each one may already be a day of some other year.
const WORDS_MS = 300;
const DAY_MS = 800;

const KINDS = (): { id: Kind; label: string }[] => [
  { id: "messages", label: L("ui.searchPage.messages") },
  ...(serves("wiki")
    ? [{ id: "wiki" as const, label: L("ui.searchPage.wiki") }]
    : []),
  ...(serves("docs")
    ? [{ id: "documents" as const, label: L("ui.searchPage.documents") }]
    : []),
];

// The view without the filters that are empty, for the same search to be the same view.
const withFilters = (view: SearchView, change: Filters): SearchView => {
  const {
    author = "",
    conversation = "",
    from = "",
    in: kind,
    q,
    to = "",
  } = { ...view, ...change };
  return {
    kind: "search",
    q,
    ...(kind === undefined ? {} : { in: kind }),
    ...(from === "" ? {} : { from }),
    ...(to === "" ? {} : { to }),
    ...(author === "" ? {} : { author }),
    ...(conversation === "" ? {} : { conversation }),
  };
};

const moment = (at: number): string =>
  new Date(at).toLocaleString(locale(), {
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    month: "short",
    year: "numeric",
  });

const dayOf = (at: number): string =>
  new Date(at).toLocaleDateString(locale(), {
    day: "2-digit",
    month: "long",
    year: "numeric",
  });

const byLabel = (a: { label: string }, b: { label: string }): number =>
  a.label.localeCompare(b.label, locale());

// What can be picked is what this page has already: nobody and nothing that its reader doesn't see is asked for here.
const authorsOf = (s: State): { value: string; label: string }[] => [
  ...[...s.people, ...s.former]
    .map(({ id }) => ({
      label: personName(s, id),
      value: authorFilter({ id, kind: "person" }),
    }))
    .toSorted(byLabel),
  ...s.agents
    .filter((agent) => isTeam(agent) || agent.kind === "tuca")
    .map(({ id, name }) => ({
      label: name,
      value: authorFilter({ id, kind: "agent" }),
    }))
    .toSorted(byLabel),
];

const conversationsOf = (s: State): { value: string; label: string }[] => {
  const named = s.conversations.map((conversation) => {
    const title = conversationTitle(s, conversation);
    const isChannel =
      conversation.kind === "channel" && conversation.pair === undefined;
    return {
      isChannel,
      label: isChannel ? `#${title}` : title,
      value: conversation.id,
    };
  });
  return named
    .toSorted(
      (a, b) => Number(b.isChannel) - Number(a.isChannel) || byLabel(a, b)
    )
    .map(({ label, value }) => ({ label, value }));
};

// The choices with the one in the address, which may be of something lost meanwhile. Its name isn't known here then.
const choices = (
  any: string,
  all: { value: string; label: string }[],
  picked: string | undefined,
  gone: string
): { value: string; label: string }[] => [
  { label: any, value: ANY },
  ...(picked === undefined || all.some(({ value }) => value === picked)
    ? []
    : [{ label: gone, value: picked }]),
  ...all,
];

// A day, kept here while it is written.
const Day = ({
  label,
  onDay,
  value,
}: {
  label: string;
  onDay: (day: string) => void;
  value: string;
}): ReactNode => {
  const [written, setWritten] = useState(value);
  // Another day came from outside, as with the filters cleared.
  const [known, setKnown] = useState(value);
  if (known !== value) {
    setKnown(value);
    setWritten(value);
  }
  const last = useRef({ onDay, value });
  useLayoutEffect(() => {
    last.current = { onDay, value };
  }, [onDay, value]);
  const send = useCallback((day: string): void => {
    if (day !== last.current.value) {
      last.current.onDay(day);
    }
  }, []);
  useEffect(() => {
    const timer = setTimeout(() => {
      send(written);
    }, DAY_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [send, written]);
  return (
    <label className="search-page__filter">
      <span>{label}</span>
      <input
        type="date"
        value={written}
        onBlur={() => {
          send(written);
        }}
        onChange={(event) => {
          setWritten(event.target.value);
        }}
      />
    </label>
  );
};

// Opens what was found, in its place. What was lost since it was listed doesn't open.
const open = (row: Row, q: string): void => {
  const now = shown(row, q);
  if (now === undefined) {
    return;
  }
  if (now.kind === "messages") {
    const { conversationId, messageId, threadId } = now.hit;
    navigate({
      id: conversationId,
      kind: "conversation",
      message: threadId ?? messageId,
    });
    if (threadId !== undefined) {
      openThread(threadId, messageId);
    }
  } else if (now.kind === "wiki") {
    navigate({ kind: "wiki", title: now.hit.title });
  } else {
    const { folderId, id } = now.hit.doc;
    navigate({ doc: id, folder: folderId, kind: "documents" });
  }
};

const Hit = ({ row }: { row: Row }): ReactNode => {
  if (row.kind === "messages") {
    const { at, author, snippet, threadId, where } = row.hit;
    return (
      <>
        <span className="search-page__about">
          <strong>{author === "" ? L("ui.store.someone") : author}</strong>
          <span>{where}</span>
          {threadId !== undefined && <span>{L("ui.searchPage.inThread")}</span>}
          <time dateTime={new Date(at).toISOString()}>{moment(at)}</time>
        </span>
        <span className="search-page__words">{snippet}</span>
      </>
    );
  }
  const { at, name, snippet } =
    row.kind === "wiki"
      ? { at: row.hit.at, name: row.hit.title, snippet: row.hit.snippet }
      : {
          at: row.hit.doc.updatedAt,
          name: row.hit.doc.name,
          snippet: row.hit.snippet,
        };
  return (
    <>
      <span className="search-page__about">
        <strong>{name}</strong>
        <time dateTime={new Date(at).toISOString()}>
          {L("ui.searchPage.changed", { when: moment(at) })}
        </time>
      </span>
      {snippet !== "" && (
        <span className="search-page__words">
          {/* The wiki's search marks the words it found. */}
          {snippet.replaceAll("**", "")}
        </span>
      )}
    </>
  );
};

const LIST = ".search-page__hit";
const REST = ".search-page__rest";

// Along the list, and from its first result back to the field. Tab goes through each of them too.
const step = (
  event: KeyboardEvent<HTMLElement>,
  root: HTMLElement | null,
  field: HTMLElement | null
): void => {
  const { altKey, ctrlKey, currentTarget, key, metaKey, shiftKey } = event;
  if (altKey || ctrlKey || metaKey || shiftKey) {
    return;
  }
  const hits = [...(root?.querySelectorAll<HTMLElement>(LIST) ?? [])];
  const at = hits.indexOf(currentTarget);
  const to = new Map<string, HTMLElement | null | undefined>([
    ["ArrowDown", hits[at + 1] ?? currentTarget],
    ["ArrowUp", at === 0 ? field : hits[at - 1]],
    ["End", hits.at(-1)],
    ["Home", hits[0]],
  ]).get(key);
  if (to) {
    event.preventDefault();
    to.focus();
  }
};

const Missed = ({
  onAgain,
  words,
}: {
  onAgain: () => void;
  words: string;
}): ReactNode => (
  <p className="search-page__missed">
    {words}{" "}
    <button
      type="button"
      className="btn btn--ghost btn--sm"
      onKeyDown={pressOnce}
      onClick={onAgain}
    >
      {L("ui.dialogs.tryAgain")}
    </button>
  </p>
);

// What comes after the last result: more of them, further back, or what didn't come.
const Rest = ({
  count,
  onMore,
  results,
}: {
  count: number;
  onMore: () => void;
  results: Results;
}): ReactNode => {
  const { found, hasFailedToAdd, isAdding } = results;
  if (found?.next === undefined) {
    return null;
  }
  const { searchedTo } = found;
  return (
    <div className="search-page__rest">
      {/* With nothing on the list yet, it is what the page says over it. */}
      {searchedTo !== undefined && count > 0 && (
        <p>{L("ui.searchPage.lookedBackTo", { day: dayOf(searchedTo) })}</p>
      )}
      {hasFailedToAdd ? (
        <Missed words={L("ui.searchPage.moreFailed")} onAgain={onMore} />
      ) : (
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          aria-disabled={isAdding}
          onKeyDown={pressOnce}
          onClick={onMore}
        >
          {isAdding
            ? L("ui.dialogs.searching")
            : L(
                searchedTo === undefined
                  ? "ui.searchPage.more"
                  : "ui.searchPage.further"
              )}
        </button>
      )}
    </div>
  );
};

// How the search is going, for a screen reader to hear too.
const saidOf = (view: SearchView, results: Results, count: number): string => {
  const { found, hasFailed, isReading } = results;
  if (!isLongEnough(view.q)) {
    return view.q.trim() === "" ? "" : L("shared.searchResults.tooShort");
  }
  if (isBackwards(view) || hasFailed) {
    return "";
  }
  if (isReading || found === undefined) {
    return L("ui.dialogs.searching");
  }
  const { next, searchedTo } = found;
  if (next !== undefined) {
    if (count > 0) {
      return L("ui.searchPage.soFar", { n: count });
    }
    return searchedTo === undefined
      ? ""
      : L("ui.searchPage.nothingSince", { day: dayOf(searchedTo) });
  }
  if (count === 0) {
    return L("ui.searchPage.nothing", { q: view.q.trim() });
  }
  return count === 1
    ? L("ui.searchPage.one")
    : L("ui.searchPage.many", { n: count });
};

// Where the page was left: its scroll, and the keyboard on the result that was opened.
const useLeftPlace = (
  view: SearchView,
  root: RefObject<HTMLDivElement | null>,
  field: RefObject<HTMLInputElement | null>
): void => {
  const now = useRef(view);
  useLayoutEffect(() => {
    now.current = view;
  }, [view]);
  useLayoutEffect(() => {
    const scroller = root.current?.closest(".page__scroll");
    const left = placeIn(now.current);
    const opened = [
      ...(root.current?.querySelectorAll<HTMLElement>(LIST) ?? []),
    ].find((hit) => hit.dataset.key === left?.opened);
    if (left !== undefined && scroller) {
      scroller.scrollTop = left.scroll;
    }
    if (opened !== undefined) {
      opened.focus({ preventScroll: true });
    } else if (!touchScreen()) {
      field.current?.focus({ preventScroll: true });
    }
    return () => {
      if (scroller) {
        keepPlace(now.current, { scroll: scroller.scrollTop });
      }
    };
  }, [field, root]);
};

// The button that asks for the next page goes as it comes: the keyboard goes on from the first result that it brought.
const useNextPage = (
  results: Results,
  count: number,
  root: RefObject<HTMLDivElement | null>
): (() => void) => {
  const { isAdding, more } = results;
  const had = useRef<number>(undefined);
  useLayoutEffect(() => {
    const first = had.current;
    if (first === undefined || isAdding) {
      return;
    }
    had.current = undefined;
    const here = document.activeElement;
    if (here !== document.body && here?.closest(REST) === null) {
      return;
    }
    const hits = [...(root.current?.querySelectorAll<HTMLElement>(LIST) ?? [])];
    const next =
      hits[first] ??
      root.current?.querySelector<HTMLElement>(`${REST} button`) ??
      hits.at(-1);
    next?.focus({ preventScroll: true });
  }, [isAdding, root]);
  return () => {
    had.current = count;
    more();
  };
};

const FilterFields = ({ view }: { view: SearchView }): ReactNode => {
  const zone = useId();
  // What the names come from. Drawn again only as one of these changes, and not with each message that comes.
  useStore((s) => s.agents);
  useStore((s) => s.conversations);
  useStore((s) => s.former);
  useStore((s) => s.people);
  const authors = authorsOf(getState());
  const rooms = conversationsOf(getState());
  const change = (filters: Filters): void => {
    changeSearch(withFilters(view, filters));
  };
  const ofMessages = view.in === undefined;
  return (
    <fieldset className="search-page__filters" aria-describedby={zone}>
      <legend className="sr-only">{L("ui.searchPage.filters")}</legend>
      {ofMessages && (
        <>
          <div className="search-page__filter">
            <span aria-hidden>{L("ui.searchPage.author")}</span>
            <Select
              searchable
              aria-label={L("ui.searchPage.author")}
              value={view.author ?? ANY}
              onChange={(author) => {
                change({ author: author ?? ANY });
              }}
              options={choices(
                L("ui.searchPage.anyone"),
                authors,
                view.author,
                L("ui.searchPage.authorGone")
              )}
            />
          </div>
          <div className="search-page__filter">
            <span aria-hidden>{L("ui.searchPage.conversation")}</span>
            <Select
              searchable
              aria-label={L("ui.searchPage.conversation")}
              value={view.conversation ?? ANY}
              onChange={(conversation) => {
                change({ conversation: conversation ?? ANY });
              }}
              options={choices(
                L("ui.searchPage.anywhere"),
                rooms,
                view.conversation,
                L("ui.searchPage.conversationGone")
              )}
            />
          </div>
        </>
      )}
      <Day
        label={L("ui.searchPage.from")}
        value={view.from ?? ""}
        onDay={(from) => {
          change({ from });
        }}
      />
      <Day
        label={L("ui.searchPage.to")}
        value={view.to ?? ""}
        onDay={(to) => {
          change({ to });
        }}
      />
      <p id={zone} className="search-page__zone">
        {L(ofMessages ? "ui.searchPage.sentIn" : "ui.searchPage.changedIn", {
          zone: new Intl.DateTimeFormat().resolvedOptions().timeZone,
        })}
      </p>
    </fieldset>
  );
};

export const SearchPage = ({ view }: { view: SearchView }): ReactNode => {
  const root = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const results = useResults(view);
  // Conversations come and go, and messages change, with the list here.
  useStore((s) => s.conversations);
  useStore((s) => s.messagesRev);
  const rows = (results.found?.rows ?? []).flatMap(
    (row) => shown(row, view.q) ?? []
  );
  useLeftPlace(view, root, field);
  const more = useNextPage(results, rows.length, root);

  // What is written, and the words that the view has of it: others may come there by "Go to", or going back.
  const [written, setWritten] = useState(view.q);
  const [known, setKnown] = useState(view.q);
  if (known !== view.q) {
    setKnown(view.q);
    setWritten(view.q);
  }
  const latest = useRef(view);
  useLayoutEffect(() => {
    latest.current = view;
  }, [view]);
  const send = useCallback((q: string): void => {
    if (q !== latest.current.q) {
      changeSearch(withFilters(latest.current, { q }));
    }
  }, []);
  useEffect(() => {
    const timer = setTimeout(() => {
      send(written);
    }, WORDS_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [send, written]);

  const kinds = KINDS();
  const isFiltered =
    (view.from ?? view.to) !== undefined ||
    (view.in === undefined && (view.author ?? view.conversation) !== undefined);
  const said = saidOf(view, results, rows.length);
  const wasFound = results.found !== undefined && !results.hasFailed;
  return (
    <Page title={L("ui.searchPage.title")}>
      <div ref={root} className="search-page">
        <div className="search-page__field">
          <Icon name="search" size={16} />
          <input
            ref={field}
            type="search"
            enterKeyHint="search"
            autoComplete="off"
            maxLength={SEARCH_LIMITS.words}
            aria-label={L("ui.searchPage.words")}
            placeholder={L("ui.searchPage.words")}
            value={written}
            onChange={(event) => {
              setWritten(event.target.value);
            }}
            onKeyDown={(event) => {
              if (isHeldOrComposing(event.nativeEvent)) {
                return;
              }
              if (event.key === "Enter") {
                event.preventDefault();
                if (written === view.q) {
                  results.again();
                } else {
                  send(written);
                }
              } else if (event.key === "ArrowDown") {
                event.preventDefault();
                root.current?.querySelector<HTMLElement>(LIST)?.focus();
              }
            }}
          />
        </div>
        {kinds.length > 1 && (
          <div
            className="segmented"
            role="radiogroup"
            aria-label={L("ui.searchPage.kind")}
            {...radioKeys("picks")}
          >
            {kinds.map(({ id, label }) => {
              const isOn = id === (view.in ?? "messages");
              return (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={isOn}
                  className={isOn ? "is-active" : ""}
                  onClick={() => {
                    const { in: _was, ...rest } = latest.current;
                    changeSearch(
                      id === "messages" ? rest : { ...rest, in: id }
                    );
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>
        )}
        <FilterFields view={view} />
        {isBackwards(view) && (
          <p role="alert" className="field__error">
            {L("ui.searchPage.backwards")}
          </p>
        )}
        <p role="status" className="search-page__said">
          {said}
        </p>
        {results.hasFailed && (
          <div role="alert">
            <Missed
              words={L("ui.searchPage.failed")}
              onAgain={() => {
                field.current?.focus();
                results.again();
              }}
            />
          </div>
        )}
        {rows.length > 0 && (
          <ul className="search-page__list">
            {rows.map((row) => (
              <li key={row.key}>
                <button
                  ref={goesByItself}
                  type="button"
                  className="search-page__hit"
                  data-key={row.key}
                  onKeyDown={(event) => {
                    pressOnce(event);
                    step(event, root.current, field.current);
                  }}
                  onClick={() => {
                    keepPlace(view, { opened: row.key });
                    open(row, view.q);
                  }}
                >
                  <Hit row={row} />
                </button>
              </li>
            ))}
          </ul>
        )}
        {wasFound && (
          <Rest count={rows.length} onMore={more} results={results} />
        )}
        {wasFound && rows.length === 0 && isFiltered && (
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={() => {
              field.current?.focus();
              changeSearch(
                withFilters(view, {
                  author: "",
                  conversation: "",
                  from: "",
                  to: "",
                })
              );
            }}
          >
            {L("ui.searchPage.clear")}
          </button>
        )}
      </div>
    </Page>
  );
};
