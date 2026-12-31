// Who has an agent's desktop (docs/adr/0021, "A troca de quem usa a tela"). Only
// the rules, with nothing of the box or of who may: ./postgres/desks.ts asks
// those, and passes the desktop on between `begin` and `settle`.
//
// Each change takes a turn of its own, and there is one at a time. From its
// start until the box said that the desktop was passed on, nobody sees it or
// acts on it.
export type Standing =
  | { is: "held"; personId: string }
  | { is: "reply"; replyId: string }
  // The last reply has stopped watching. Its windows may be used again.
  | { is: "resting" }
  // Control ended without being given back: only whoever takes it sees it.
  | { is: "hidden" }
  | { is: "shown" };

export interface Control {
  standing: Standing;
  // Under way.
  to?: Standing;
  turn: number;
}

export type Ask =
  | { do: "clear"; turn: number }
  | { do: "finish"; replyId: string }
  | { do: "hide" }
  | { do: "reply"; fresh: boolean; replyId: string }
  | {
      do: "return";
      clean: boolean;
      personId: string;
      reserved?: boolean;
      turn: number;
    }
  | { do: "take"; personId: string };

export interface Began {
  control: Control;
  // Every program is closed on the way.
  fresh: boolean;
}

// The box is passed to the first turn as it opens.
export const FIRST: Control = { standing: { is: "shown" }, turn: 1 };

export const isHolder = ({ standing }: Control, personId: string): boolean =>
  standing.is === "held" && standing.personId === personId;

// Whether this person may act on it, with what they know of it.
export const acts = (now: Control, personId: string, turn: number): boolean =>
  now.to === undefined && now.turn === turn && isHolder(now, personId);

// The same for its picture. With someone in control, only they see it.
export const sees = (now: Control, personId: string, turn: number): boolean =>
  now.to === undefined &&
  now.turn === turn &&
  (now.standing.is === "shown" || isHolder(now, personId));

// busy: somebody has it, or is about to. changed: it is no longer what whoever
// asks thinks it is.
export function begin(now: Control, ask: Ask): Began | "busy" | "changed" {
  const { standing } = now;
  if (now.to !== undefined) {
    return "busy";
  }
  const passes = (to: Standing, fresh: boolean, from = standing): Began => ({
    control: { standing: from, to, turn: now.turn + 1 },
    fresh,
  });
  if (ask.do === "take") {
    return standing.is === "held"
      ? "busy"
      : passes(
          { is: "held", personId: ask.personId },
          false,
          standing.is === "reply" ? { is: "resting" } : standing
        );
  }
  if (ask.do === "return") {
    return acts(now, ask.personId, ask.turn)
      ? passes({ is: ask.reserved === true ? "resting" : "shown" }, ask.clean)
      : "changed";
  }
  if (ask.do === "clear") {
    return (standing.is === "hidden" || standing.is === "resting") &&
      now.turn === ask.turn
      ? passes({ is: "shown" }, true)
      : "changed";
  }
  if (ask.do === "reply") {
    return standing.is === "held" || standing.is === "reply"
      ? "busy"
      : passes({ is: "reply", replyId: ask.replyId }, ask.fresh, {
          is: "resting",
        });
  }
  if (ask.do === "finish") {
    return standing.is === "reply" && standing.replyId === ask.replyId
      ? passes({ is: "resting" }, false, { is: "resting" })
      : "changed";
  }
  return standing.is === "held"
    ? passes({ is: "hidden" }, false, { is: "hidden" })
    : "changed";
}

// Why this person may not close it, with what they know of it. Whoever took it
// since then may have left something there.
export function whyOpen(
  now: Control,
  personId: string,
  turn: number
): "busy" | "changed" | undefined {
  if (now.to !== undefined) {
    return "busy";
  }
  if (now.turn !== turn) {
    return "changed";
  }
  return now.standing.is === "held" && !isHolder(now, personId)
    ? "busy"
    : undefined;
}

// The box passed it on. Refused at the last moment, it goes back to how it was:
// nobody saw it meanwhile.
export const settle = (
  { standing, to, turn }: Control,
  granted: boolean
): Control => ({ standing: granted ? (to ?? standing) : standing, turn });
