// The phone apps carry the services that can be connected, because the server doesn't send them: the page has this
// list in it too. After a change to src/shared/connector-catalog.ts, to connector-abilities.ts or to their texts:
// `npx vitest run test/mobile-connector-catalog.test.ts -u`, then `npm run strings` in mobile/android, which copies the
// file to that app: until then, the test of the two files fails.
import { readFileSync } from "node:fs";
import path from "node:path";

import { expect, test } from "vitest";

import { abilitiesOf } from "../src/shared/connector-abilities";
import {
  CATALOG,
  CATEGORIES,
  ownAppGuide,
} from "../src/shared/connector-catalog";
import type { AppProvider } from "../src/shared/connector-catalog";
import { inLang, L } from "../src/shared/lang";
import type { Lang } from "../src/shared/lang";

const FILE = path.join(
  import.meta.dirname,
  "../mobile/ios/Tucano/Resources/connector-catalog.json"
);
const ANDROID = path.join(
  import.meta.dirname,
  "../mobile/android/src/generated/connector-catalog.json"
);

// Where the apps put the server's own return address, in a text and, encoded, in a link. Only letters: it reads the
// same encoded.
const ADDRESS = "RETURNADDRESS";

const PROVIDERS: AppProvider[] = ["google", "slack"];

// What the page offers (ConnectService.tsx): a program on someone's computer isn't reached from a server.
const services = () =>
  CATALOG.filter((entry) => entry.local === undefined).map((entry) => ({
    about: entry.about(),
    app: entry.app?.provider,
    auth: entry.auth,
    category: entry.category,
    fields: (entry.fields ?? []).map((field) => ({
      hint: field.hint?.(),
      id: field.id,
      label: field.label(),
      placeholder: field.placeholder(),
      secret: field.secret === true,
    })),
    id: entry.id,
    name: entry.name,
    note: entry.note?.(),
    // What agents can do there, said before connecting it.
    reads: abilitiesOf(entry.id)?.reads,
    warning: entry.warning?.(),
    writes: abilitiesOf(entry.id)?.writes,
  }));

const catalog = (lang: Lang) =>
  inLang(lang, () => ({
    categories: CATEGORIES(),
    guides: Object.fromEntries(
      PROVIDERS.map((provider) => [
        provider,
        ownAppGuide(provider, ADDRESS, true),
      ])
    ),
    services: services(),
  }));

test("gives the phone apps the services that the page offers", async () => {
  const both = { en: catalog("en"), pt: catalog("pt") };
  await expect(`${JSON.stringify(both, null, 1)}\n`).toMatchFileSnapshot(FILE);
});

test("gives the Android app the same file as the iPhone's", () => {
  expect(readFileSync(ANDROID, "utf-8")).toBe(readFileSync(FILE, "utf-8"));
});

test("leaves a place for the server's return address wherever a guide says it", () => {
  const { guides } = catalog("en");
  expect(JSON.stringify(guides.google)).toContain(ADDRESS);
  const links = (guides.slack?.steps ?? []).map((step) => step.link ?? "");
  expect(links.join(" ")).toContain(ADDRESS);
});

const read = (file: string): string =>
  readFileSync(path.join(import.meta.dirname, "../mobile", file), "utf-8");

// Around that list, in the form. The Portuguese is in each screen, and is the key of the phones' texts.
test.each(["can", "levelRead", "canWrite", "canWriteAsks", "canWho"])(
  "says what agents can do in the page's own words: %s",
  (name) => {
    const words = (lang: Lang) =>
      inLang(lang, () => L(`ui.connections.${name}`));
    expect(read("ios/Tucano/ServiceSheet.swift")).toContain(
      `Text("${words("pt")}")`
    );
    expect(read("android/src/screens/Connectors.tsx")).toContain(
      `t('${words("pt")}')`
    );
    const localizations = { en: { stringUnit: { value: words("en") } } };
    expect(JSON.parse(read("ios/Tucano/Localizable.xcstrings"))).toMatchObject({
      strings: { [words("pt")]: { localizations } },
    });
  }
);
