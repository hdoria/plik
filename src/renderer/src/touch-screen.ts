// A phone or a tablet: focusing the message field there raises the keyboard over the
// conversation, so it only takes the focus when the person taps it.
export const touchScreen = (): boolean =>
  typeof matchMedia === "function" &&
  matchMedia("(hover: none) and (pointer: coarse)").matches;
