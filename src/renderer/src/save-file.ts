// A file this page made by itself, for the person to keep: the agents taken out, the
// team, the skill for another app, the original of a wiki source.
//
// The browser takes it from the address as the link is clicked. The Android app can't:
// there it is the app that downloads, from outside of this page, where a blob: address
// opens nothing, and all it is given is that address. So for a while the file stays here
// with its name, for the app to ask for (mobile/android/src/core/PageMade.ts). Only this
// page has it: a frame in it, or another page, is of another origin.

/** As the app asks for it, a piece at a time: the answer goes to it as JSON. */
type Ask = (
  address: string,
  from: number,
  most: number
) => { name: string; size: number; data: string } | null;

declare global {
  interface Window {
    tucanoFile?: Ask;
  }
}

/** How long it stays: for the biggest one to be read on a slow phone. */
export const KEPT = 60_000;

const files = new Map<string, { bytes: Uint8Array; name: string }>();

// Letters at a time: a call takes so many arguments and no more.
const STEP = 0x80_00;

const ask: Ask = (address, from, most) => {
  const file = files.get(address);
  if (file === undefined) {
    return null;
  }
  const { bytes, name } = file;
  const part = bytes.subarray(from, from + most);
  let letters = "";
  for (let at = 0; at < part.length; at += STEP) {
    letters += String.fromCodePoint(...part.subarray(at, at + STEP));
  }
  return { data: btoa(letters), name, size: bytes.length };
};

export const saveFile = (
  name: string,
  content: string | Uint8Array<ArrayBuffer>,
  type = ""
): void => {
  const bytes =
    typeof content === "string" ? new TextEncoder().encode(content) : content;
  const address = URL.createObjectURL(new Blob([bytes], { type }));
  files.set(address, { bytes, name });
  window.tucanoFile = ask;
  const link = document.createElement("a");
  link.href = address;
  link.download = name;
  link.click();
  setTimeout(() => {
    files.delete(address);
    URL.revokeObjectURL(address);
  }, KEPT);
};
