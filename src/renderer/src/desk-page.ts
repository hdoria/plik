// What an agent's desktop says on its page, and what may be done with it, at
// each point it may be (docs/adr/0021). The page itself is
// components/AgentDesk.tsx.
import type { DeskAsking, DeskStep, DeskView } from "../../shared/desks";
import { L, locale } from "../../shared/lang";

// use: the files it asks about. retry: opens it again, in case they are there
// now.
export type DeskAct =
  | "begin-empty"
  | "erase"
  | "open"
  | "retry"
  | "use"
  | DeskStep;

interface Question {
  body: string;
  confirm: string;
  title: string;
}

// By the clock of the machine that kept them.
const keptAt = ({ kept }: DeskAsking): string =>
  kept === undefined
    ? ""
    : new Date(kept.at).toLocaleString(locale(), {
        dateStyle: "medium",
        timeStyle: "short",
      });

const askedOf = (view: DeskAsking): string =>
  ({
    gone: () => L("ui.desk.asksGone"),
    other: () => L("ui.desk.asksOther", { when: keptAt(view) }),
    spoiled: () => L("ui.desk.asksSpoiled"),
    unseen: () => L("ui.desk.asksUnseen"),
  })[view.why]();

// Why there is none to open. Without files, it isn't of whoever asks, or never
// was.
const goneOf = (hasFiles: boolean, isArchived: boolean): string => {
  if (!hasFiles) {
    return L("ui.desk.gone");
  }
  return L(isArchived ? "ui.desk.archived" : "ui.desk.notNow");
};

// Where it stands, in words. who: the one in control.
export function standingOf(
  view: DeskView | undefined,
  {
    isArchived,
    isMine,
    who,
  }: { isArchived: boolean; isMine: boolean; who: string }
): string {
  if (view === undefined) {
    return L("ui.workspaceManager.loading");
  }
  if (view.state === "asks") {
    return askedOf(view);
  }
  if (view.state === "closed") {
    return L(view.gaveWay === true ? "ui.desk.gaveWay" : "ui.desk.closed");
  }
  if (view.state === "none") {
    return goneOf(view.files !== undefined, isArchived);
  }
  return {
    changing:
      who === ""
        ? L("ui.desk.changing")
        : L("ui.desk.changingTo", { name: who }),
    closing: L("ui.desk.closing"),
    held: isMine ? L("ui.desk.mine") : L("ui.desk.heldBy", { name: who }),
    hidden: L("ui.desk.hidden"),
    opening: L("ui.desk.opening"),
    shown: L("ui.desk.live"),
  }[view.state];
}

const ACTS: Record<DeskView["state"], readonly DeskAct[]> = {
  asks: ["retry", "begin-empty"],
  changing: [],
  closed: ["open"],
  closing: [],
  held: ["return", "close"],
  hidden: ["take", "clear", "close"],
  none: [],
  opening: [],
  shown: ["take", "close"],
};

// What this person may do with it as it stands. The first one loses nothing.
// Erasing its files is apart from these.
export function actsOf(
  view: DeskView | undefined,
  isMine: boolean
): readonly DeskAct[] {
  if (view === undefined || (view.state === "held" && !isMine)) {
    return [];
  }
  const acts = ACTS[view.state];
  if (view.state === "asks") {
    return view.kept === undefined ? acts : ["use", ...acts];
  }
  const isUnkept = "unkept" in view && acts.includes("close");
  return isUnkept ? [...acts, "close-anyway"] : acts;
}

export function labelOf(
  what: DeskAct,
  state: DeskView["state"] | undefined
): string {
  if (what === "take") {
    return L(state === "hidden" ? "ui.desk.takeAndCheck" : "ui.desk.take");
  }
  return {
    "begin-empty": L("ui.desk.beginEmpty"),
    clear: L("ui.desk.clear"),
    close: L("ui.desk.close"),
    "close-anyway": L("ui.desk.closeAnyway"),
    erase: L("ui.desk.erase"),
    open: L("ui.desk.open"),
    retry: L("ui.desk.retry"),
    return: L("ui.desk.return"),
    "return-clean": L("ui.desk.closeAndReturn"),
    use: L("ui.desk.use"),
  }[what];
}

const lostToBegin = (view: DeskAsking): string => {
  if (view.kept !== undefined) {
    return L("ui.desk.beginEmptyOther", { when: keptAt(view) });
  }
  return L(
    view.why === "spoiled"
      ? "ui.desk.beginEmptySpoiled"
      : "ui.desk.beginEmptyNone"
  );
};

// What is asked before something is lost, saying what. Undefined: nothing is.
export function questionOf(
  what: DeskAct,
  view: DeskView,
  name: string
): Question | undefined {
  const confirm = labelOf(what, view.state);
  if (what === "begin-empty" && view.state === "asks") {
    const title = L("ui.desk.beginEmptyTitle");
    return { body: lostToBegin(view), confirm, title };
  }
  if (what === "clear") {
    const title = L("ui.desk.clearTitle");
    return { body: L("ui.desk.clearBody"), confirm, title };
  }
  if (what === "close") {
    const title = L("ui.desk.closeTitle");
    return { body: L("ui.desk.closeBody"), confirm, title };
  }
  if (what === "close-anyway") {
    const title = L("ui.desk.closeAnywayTitle");
    return { body: L("ui.desk.closeAnywayBody"), confirm, title };
  }
  if (what === "erase") {
    const title = L("ui.desk.eraseTitle", { name });
    return { body: L("ui.desk.eraseBody", { name }), confirm, title };
  }
  return undefined;
}

// Whether what was confirmed is still what was asked: another person may have
// chosen meanwhile, and the copy there be another. What is open says that by its
// turn, which the server checks.
export const isStill = (asked: DeskView, now: DeskView | undefined): boolean =>
  asked.state !== "asks" ||
  (now?.state === "asks" &&
    now.why === asked.why &&
    now.kept?.id === asked.kept?.id);
