import { foldText } from "../../shared/fold-text";

/**
 * The `#name` to write beside a channel's label. None when it is the label again
 * in small letters: "Formação" and #formacao. Not measured with `channelName`,
 * which also drops what a #name can't hold: "R&D" gives #rd and "Satış" gives
 * #sats, which no one would guess.
 */
export const channelHandle = (name: string, label = ""): string | undefined => {
  const same = foldText(label.trim()).replaceAll(/\s+/gu, "-") === name;
  return label === "" || same ? undefined : `#${name}`;
};
