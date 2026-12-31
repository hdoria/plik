// Reads the "Activity" of People and roles (components/TeamHistory.tsx) page by
// page, for one choice of person and kind. The older pages and the news are
// asked for apart, so neither drops the other nor what already came.
import { ACTIVITY_PAGE_SIZE } from "../../shared/administration";
import type { ActivityEntry } from "../../shared/types";
import { readAgain } from "./read-again";
import { call } from "./rpc";
import { NoAnswer } from "./rpc-errors";

export interface ActivityChoice {
  kind: string;
  personId: string;
}

export interface ActivityShown {
  // The ids of the entries that came back, with what is new among them. They stay so, whatever comes after them.
  back: ReadonlySet<string>;
  entries: ActivityEntry[];
  // No answer came, for the pages or for the news.
  lost: boolean;
  // There are older ones to ask for.
  more: boolean;
  // What happened since is being read, with the entries still here.
  news: boolean;
  // These are the entries that were here before, back again: not news to anyone.
  quiet: boolean;
  // A page of them is on its way, the first or an older one.
  waits: boolean;
}

export const NO_ACTIVITY_YET: ActivityShown = {
  back: new Set(),
  entries: [],
  lost: false,
  more: false,
  news: false,
  quiet: false,
  waits: true,
};

export interface ActivityReader {
  // Something happened: brings what is new to the top.
  news: () => void;
  older: () => void;
  retry: () => void;
  // How many entries it has or was asked for, to bring as many back.
  rows: () => number;
  stop: () => void;
}

// However many things happen, the news are asked for once at a time, and this
// long after the last ones came.
const REST_MS = 1000;

// As many pages as one change may bring, of news or of what was here before.
const MOST_ENTRIES = 10 * ACTIVITY_PAGE_SIZE;

// The newest entries over the ones that were here. The server's own order wins
// down to the last one that both have, and the older ones stay below it.
const over = (
  newest: ActivityEntry[],
  before: ActivityEntry[]
): ActivityEntry[] => {
  const ids = new Set(newest.map((e) => e.id));
  const last = before.findLastIndex((e) => ids.has(e.id));
  return [...newest, ...before.slice(last + 1)];
};

// `rows`: how many were on the page before, when it comes back. The first page
// is given as soon as it comes, and the others follow.
export const readActivity = ({
  choice: { kind, personId },
  onChange,
  onRefused,
  rows,
}: {
  choice: ActivityChoice;
  onChange: (shown: ActivityShown) => void;
  onRefused: () => void;
  rows: number;
}): ActivityReader => {
  let shown: ActivityShown = { ...NO_ACTIVITY_YET, quiet: rows > 0 };
  let wanted = Math.min(rows, MOST_ENTRIES);
  let opened = false;
  // Which of the two got no answer.
  const lost = { news: false, pages: false };
  // Something happened that no answer has yet.
  let behind = false;
  let resting: ReturnType<typeof setTimeout> | undefined;
  const stops: { news?: () => void; pages?: () => void } = {};

  const change = (part: Partial<ActivityShown>): void => {
    shown = { ...shown, ...part, lost: lost.news || lost.pages };
    onChange(shown);
  };
  const stop = (): void => {
    stops.news?.();
    stops.pages?.();
    clearTimeout(resting);
  };
  const ask = (
    what: "news" | "pages",
    last: ActivityEntry | undefined,
    came: (page: ActivityEntry[]) => void
  ): void => {
    stops[what] = readAgain(
      async () =>
        await call("activity", {
          ...(personId === "" ? {} : { personId }),
          ...(kind === "" ? {} : { kind }),
          ...(last === undefined ? {} : { before: last.at, beforeId: last.id }),
        }),
      came,
      (again, _before, reason) => {
        if (again) {
          return;
        }
        if (reason instanceof NoAnswer) {
          lost[what] = true;
          change(what === "news" ? { news: false } : { waits: false });
        } else {
          stop();
          onRefused();
        }
      }
    );
  };

  const readNews = (newest: ActivityEntry[], came: () => void): void => {
    ask("news", newest.at(-1), (page) => {
      const all = [...newest, ...page];
      const whole = page.length < ACTIVITY_PAGE_SIZE;
      const here = new Set(shown.entries.map((e) => e.id));
      const met = page.some((e) => here.has(e.id));
      if (!whole && !met && all.length < MOST_ENTRIES) {
        // More than a page of news: up to what was here, or some would be missing.
        readNews(all, came);
        return;
      }
      // Too many to reach it: what was here is among the older ones again.
      change(
        whole || !met
          ? { entries: all, more: !whole, news: false }
          : { entries: over(all, shown.entries), news: false }
      );
      came();
    });
  };
  const news = (): void => {
    behind = !opened || shown.news || resting !== undefined;
    if (behind) {
      return;
    }
    lost.news = false;
    // What was here before may still be on its way back.
    change({ news: true, quiet: shown.quiet && shown.waits });
    readNews([], () => {
      resting = setTimeout(() => {
        resting = undefined;
        if (behind) {
          news();
        }
      }, REST_MS);
    });
  };
  const readPage = (): void => {
    lost.pages = false;
    change({ waits: true });
    const last = shown.entries.at(-1);
    ask("pages", last, (page) => {
      if (shown.entries.at(-1)?.id !== last?.id) {
        // The news took the place of what these are older than.
        readPage();
        return;
      }
      const here = new Set(shown.entries.map((e) => e.id));
      const entries = [
        ...shown.entries,
        ...page.filter((e) => !here.has(e.id)),
      ];
      const more = page.length === ACTIVITY_PAGE_SIZE;
      const goesOn = more && entries.length < wanted;
      opened = true;
      change({
        ...(shown.quiet
          ? { back: new Set([...shown.back, ...page.map((e) => e.id)]) }
          : {}),
        entries,
        more,
        waits: goesOn,
      });
      if (goesOn) {
        readPage();
      } else {
        wanted = 0;
      }
      if (behind) {
        news();
      }
    });
  };

  readPage();
  return {
    news: () => {
      if (!opened && lost.pages) {
        // It is all news to who has seen none of it.
        readPage();
      } else {
        news();
      }
    },
    older: () => {
      if (shown.waits) {
        return;
      }
      wanted = shown.entries.length + 1;
      change({ quiet: false });
      readPage();
    },
    retry: () => {
      if (lost.pages) {
        readPage();
      }
      if (lost.news) {
        news();
      }
    },
    rows: () => Math.max(wanted, shown.entries.length),
    stop,
  };
};
