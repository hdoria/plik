// The texts that this page has (src/shared/page-languages.ts): the language it
// opened in, and each one it brought since. Read before anything of the app's
// (main.tsx), so that all of it is born with its words.
import { addTexts, catalogOf, lang, setLang } from "../../shared/lang";
import type { Lang } from "../../shared/lang";
import {
  LANGUAGES_ID,
  languagesIn,
  textsIn,
} from "../../shared/page-languages";
import type { PageTexts } from "../../shared/page-languages";
import { NoAnswer } from "./rpc-errors";

declare global {
  // oxlint-disable-next-line vars-on-top no-var -- how a global is declared
  var __POPOS_TEXTS__: PageTexts | undefined;
}

// A slow phone network takes this long.
const LIMIT_MS = 30_000;

// Undefined where the app has them all: in development and in the tests.
const first = globalThis.__POPOS_TEXTS__;
const here = new Set<Lang>();
const keep = ({ code, texts }: PageTexts): void => {
  addTexts(code, texts);
  here.add(code);
};
if (first !== undefined) {
  keep(first);
  setLang(first.code);
}

export const hasLanguage = (code: Lang): boolean =>
  first === undefined || here.has(catalogOf(code));

const addressOf = (catalog: Lang): string | undefined => {
  const list = document.querySelector(`#${LANGUAGES_ID}`)?.textContent;
  return languagesIn(list ?? "{}")[catalog]?.texts;
};

// Asked for as a file, not imported: a browser may keep that a module didn't
// come, and asking again would only fail again.
export const bringLanguage = async (code: Lang): Promise<void> => {
  if (hasLanguage(code)) {
    return;
  }
  const catalog = catalogOf(code);
  const address = addressOf(catalog);
  let page: PageTexts | undefined;
  try {
    const answer =
      address === undefined
        ? undefined
        : await fetch(address, { signal: AbortSignal.timeout(LIMIT_MS) });
    page =
      answer?.ok === true ? textsIn(await answer.text(), catalog) : undefined;
  } catch {
    // The network lost it, or it took too long.
  }
  if (page === undefined) {
    throw new NoAnswer(`The texts in ${catalog} didn't come`);
  }
  keep(page);
};

// The language that the server says, when this page doesn't have its texts: it
// stays in its own, and asks for them until they come or another is said.
interface Waiting {
  onCome: (code: Lang) => void;
  // The first time that they didn't.
  onLate: (code: Lang) => void;
}
const RETRY_MS = 2000;
const RETRY_AT_MOST_MS = 60_000;
let awaited: Lang | undefined;
let waiting: Waiting | undefined;
export const awaitLanguagesWith = (told: Waiting): void => {
  waiting = told;
};

const bringAwaited = async (code: Lang, retryIn = RETRY_MS): Promise<void> => {
  let came = true;
  try {
    await bringLanguage(code);
  } catch {
    came = false;
  }
  if (awaited !== code) {
    return;
  }
  if (came) {
    awaited = undefined;
    waiting?.onCome(code);
    return;
  }
  if (retryIn === RETRY_MS) {
    waiting?.onLate(code);
  }
  setTimeout(() => {
    if (awaited === code) {
      void bringAwaited(code, Math.min(RETRY_AT_MOST_MS, retryIn * 2));
    }
  }, retryIn);
};

export const languageToShow = (said: Lang): Lang => {
  if (hasLanguage(said)) {
    awaited = undefined;
    return said;
  }
  if (awaited !== said) {
    awaited = said;
    void bringAwaited(said);
  }
  return lang();
};
