// The search's page of results in the page's address, "#/search?q=budget&from=2026-01-01": a reload brings back the
// words and the filters, and never what they found, which is asked again.
import {
  authorOfFilter,
  SEARCH_ADDRESS as ADDRESS,
  SEARCH_LIMITS,
} from "../../shared/search-results";
import type { View } from "./store";

export type SearchView = Extract<View, { kind: "search" }>;

const DAY = /^\d{4}-\d{2}-\d{2}$/u;

// When a day starts by the clock of this device, or the one `later` days after it. Nothing for what is no day.
export const dayStart = (day: string, later = 0): number | undefined => {
  if (!DAY.test(day)) {
    return undefined;
  }
  const [year = 0, month = 1, date = 1] = day.split("-").map(Number);
  // Date takes a year before 100 for one of the 1900s, unless it is set apart.
  const at = new Date(2000, 0, 1);
  at.setFullYear(year, month - 1, date);
  if (at.getMonth() !== month - 1 || at.getDate() !== date) {
    return undefined;
  }
  at.setFullYear(year, month - 1, date + later);
  return at.getTime();
};

export const isSearchAddress = (hash: string): boolean =>
  hash === ADDRESS || hash.startsWith(`${ADDRESS}?`);

export const searchToHash = (view: SearchView): string => {
  const { author, conversation, from, in: kind, q, to } = view;
  const fields = { author, conversation, from, in: kind, q, to };
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(fields)) {
    if (value !== undefined && value !== "") {
      params.set(name, value);
    }
  }
  const said = params.toString();
  return said === "" ? ADDRESS : `${ADDRESS}?${said}`;
};

// What isn't a filter of this page is left out, as with any address written by hand.
export const searchFromHash = (hash: string): SearchView => {
  const params = new URLSearchParams(hash.slice(ADDRESS.length + 1));
  const day = (name: string): string | undefined => {
    const value = params.get(name) ?? "";
    return dayStart(value) === undefined ? undefined : value;
  };
  const kind = params.get("in");
  const from = day("from");
  const to = day("to");
  const author = params.get("author") ?? "";
  const conversation = params.get("conversation") ?? "";
  return {
    kind: "search",
    q: (params.get("q") ?? "").slice(0, SEARCH_LIMITS.words),
    ...(kind === "documents" || kind === "wiki" ? { in: kind } : {}),
    ...(from === undefined ? {} : { from }),
    ...(to === undefined ? {} : { to }),
    ...(authorOfFilter(author) === undefined ? {} : { author }),
    ...(conversation === "" ? {} : { conversation }),
  };
};
