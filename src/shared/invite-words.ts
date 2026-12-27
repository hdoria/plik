import { L } from "./lang";

// An invite that asks for a code this server can't send now, in one line.
export const noCodeWords = (): string =>
  `${L("shared.invite.noCodeTitle")}. ${L("shared.invite.noCodeText")}`;
