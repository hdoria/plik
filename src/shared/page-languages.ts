// The built page brings the texts of one language, in a file of their own, and
// says where the others' are. The build writes it
// (scripts/standard/page-languages.ts), the server puts it in the person's
// language (src/server/page-language.ts), and the page reads it
// (src/renderer/src/languages.ts).

// `open` imports the texts and then the app. It is the page's only script: the
// app runs with its texts or not at all, and lost-app.js sees to either lost.
export interface PageLanguage {
  open: string;
  texts: string;
}
export type PageLanguages = Readonly<Record<string, PageLanguage | undefined>>;
export interface PageTexts {
  code: string;
  texts: Readonly<Record<string, string>>;
}

// The one the build leaves in the page.
export const BUILT_LANGUAGE = "pt";
// The page's list of them: JSON in a script that the browser never runs.
export const LANGUAGES_ID = "page-languages";
export const languagesBlock = (languages: PageLanguages): string =>
  `<script type="application/json" id="${LANGUAGES_ID}">${JSON.stringify(languages)}</script>`;
const isList = (list: unknown): list is PageLanguages =>
  typeof list === "object" && list !== null;
export const languagesIn = (block: string): PageLanguages => {
  const list: unknown = JSON.parse(block);
  return isList(list) ? list : {};
};

// A file of texts runs before the app, on opening, and is read as data by a
// page that is open already and changes language.
const BEGIN = "globalThis.__POPOS_TEXTS__=";
export const textsFile = (page: PageTexts): string =>
  `${BEGIN}${JSON.stringify(page)};\n`;

const isTextsOf = (page: unknown, code: string): page is PageTexts =>
  typeof page === "object" &&
  page !== null &&
  "texts" in page &&
  "code" in page &&
  page.code === code;
// Undefined for what comes in its place: a proxy's page, a sign-in, a part of it.
export const textsIn = (file: string, code: string): PageTexts | undefined => {
  if (!file.startsWith(BEGIN)) {
    return undefined;
  }
  try {
    const page: unknown = JSON.parse(
      file.slice(BEGIN.length, file.lastIndexOf(";"))
    );
    return isTextsOf(page, code) ? page : undefined;
  } catch {
    return undefined;
  }
};
