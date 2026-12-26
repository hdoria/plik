// The app's page in the language of whoever opens it: the texts that come with
// it, and what the server writes in it.
import { catalogOf, isLang, lang, tagOf } from "../shared/lang";
import type { Lang } from "../shared/lang";
import {
  BUILT_LANGUAGE,
  LANGUAGES_ID,
  languagesIn,
} from "../shared/page-languages";

// The one a person chose, else the installation's.
export const languageOf = (saved: unknown): Lang =>
  isLang(saved) ? saved : lang();

const LIST = new RegExp(`id="${LANGUAGES_ID}">(?<list>[^<]*)<`, "u");

// `html`: the built page, which opens in BUILT_LANGUAGE.
export const pageIn = (html: string, language: Lang): string => {
  const languages = languagesIn(LIST.exec(html)?.groups?.list ?? "{}");
  const from = languages[BUILT_LANGUAGE];
  const to = languages[catalogOf(language)];
  const page = html.replace(
    /<html lang="[^"]*"/u,
    `<html lang="${tagOf(language)}"`
  );
  return from === undefined || to === undefined
    ? page
    : page
        .replace(`src="${from.open}"`, `src="${to.open}"`)
        .replace(`href="${from.texts}"`, `href="${to.texts}"`);
};
