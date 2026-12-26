// The history of versions, for the news after an update (components/Update.tsx).
// Only its address comes with the page: it is more text than a whole screen of
// the app, and most openings have no news to show (scripts/standard/opening.ts).
import address from "../../../CHANGELOG.md?url";
import { NoAnswer } from "./rpc-errors";

const LIMIT_MS = 15_000;

// Asked for as a file, not imported: a browser may keep that a module didn't
// come, and asking again would only fail again. What comes in its place (a file
// that is gone, a proxy's page, a sign-in) counts as no answer: read as the
// history, it would say that the version has no news.
export const readChangelog = async (): Promise<string> => {
  let text = "";
  try {
    const answer = await fetch(address, {
      signal: AbortSignal.timeout(LIMIT_MS),
    });
    text = answer.ok ? await answer.text() : "";
  } catch {
    // The network lost it, or it took too long.
  }
  if (!/^## \[/mu.test(text)) {
    throw new NoAnswer("The history of versions didn't come");
  }
  return text;
};
