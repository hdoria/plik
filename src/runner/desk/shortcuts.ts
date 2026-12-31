// Run once, while the image is made: a file manager starts what a shortcut
// names when it knows the file for one, so its type goes from the list of types
// (docs/adr/0021). What is left opens as the text it is.
import { readFileSync, writeFileSync } from "node:fs";

const TYPES = "/usr/share/mime/packages/freedesktop.org.xml";
const SHORTCUT =
  /<mime-type type="application\/x-desktop">[\s\S]*?<\/mime-type>/gu;

const types = readFileSync(TYPES, "utf-8");
if (types.match(SHORTCUT)?.length !== 1) {
  throw new Error("The list of types isn't as it was");
}
writeFileSync(TYPES, types.replaceAll(SHORTCUT, ""));
