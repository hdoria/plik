import type { Page } from "playwright";

import { catalogs } from "../../src/shared/lang";
import { LANGUAGES_ID, languagesIn } from "../../src/shared/page-languages";
import { sendAgainIfCut } from "./cut-request";

const all = catalogs();
const words = (code: string, id: string): string =>
  all[code]?.[id] ?? all.en?.[id] ?? id;

// Picks a language on a page of the built server, as a person does. The page
// brings the texts and then saves the choice, and repeats neither by itself:
// when the network cuts one of them and the page says so, this picks once more.
export const pickLanguage = async (
  page: Page,
  name: string,
  // What the page shows once it is in that language.
  shown: () => Promise<void>
): Promise<void> => {
  const languages = page.getByRole("radiogroup", {
    name: "Idioma · Language",
  });
  const picked = languages.getByRole("radio", { exact: true, name });
  const code = (await picked.getAttribute("lang")) ?? "";
  // The page says that it couldn't in the language it still has.
  const now =
    (await languages
      .getByRole("radio", { checked: true })
      .getAttribute("lang")) ?? "";
  const list = await page.locator(`#${LANGUAGES_ID}`).textContent();
  const texts = languagesIn(list ?? "{}")[code]?.texts;
  if (texts === undefined) {
    throw new Error(`The page doesn't say where the texts in ${name} are`);
  }
  const didntCome = words(now, "ui.store.iCouldntBringTheLanguage").replace(
    "{language}",
    name
  );
  const notSaved = `${words(now, "ui.store.iCouldntSaveTheSetting")} ${words(now, "ui.rpc.changeNotConfirmed")}`;
  const notice = page.getByText(didntCome).or(page.getByText(notSaved)).first();
  // One of an earlier pick stays for some seconds, and says nothing of this one.
  // It stays for as long as the mouse is on it, though, and the mouse is still
  // where the last click left it: that can be right where the notice came up.
  await page.mouse.move(0, 0);
  await notice.waitFor({ state: "detached" });
  await sendAgainIfCut(page, {
    answered: shown,
    call: "setMyLanguage",
    file: new URL(texts, page.url()).href,
    send: async () => {
      await picked.click();
    },
    unconfirmed: async () => {
      await notice.waitFor();
    },
  });
};
