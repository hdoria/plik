// Who answers people: the company of the server that is open, by what that server says (GET /brand.json), or else who
// publishes the app (config/product.json), or else nobody, and then nothing leaves the phone. A report carries what
// someone else wrote, so an address is taken only as the server's page takes it (src/shared/product.ts). The iPhone's
// core does the same (Contact.swift), by the same cases (mobile/contact-cases.json).
import { at, obj, parseJSON } from "./Models";
import type { JSON as Value } from "./Models";

export interface Contact {
  readonly email: string | null;
  /** The help page, https. */
  readonly page: string | null;
  /** The privacy policy: a path of the server that said it, so it can be of no other. */
  readonly privacy: string | null;
}

export interface Publisher {
  readonly email: string | null;
  readonly page: string | null;
  /** An address of its own, https. */
  readonly privacy: string | null;
  /** Within how many hours it promises an answer. Null: it promises none. */
  readonly answerHours: number | null;
}

/** Where the app sends people now. Null: nowhere. */
export interface Ways {
  readonly email: string | null;
  readonly page: string | null;
  readonly privacy: string | null;
  readonly answerHours: number | null;
}

/** A server that answered, and gives no way to reach anyone. One that hasn't answered yet has no contact at all: null. */
export const NO_CONTACT: Contact = { email: null, page: null, privacy: null };

const LONGEST_EMAIL = 254;
const EMAIL = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/u;
const LONGEST_PAGE = 300;
/** As a server writes one: in plain characters, with nothing before the host and none of the signs that end a link. */
const PAGE =
  /^https:\/\/(?:[A-Za-z0-9._~-]+|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?(?:[/?#][!#-&(-;=?-[\]-_a-~]*)?$/u;
/** At the root of the server or in a folder of it. */
const PRIVACY = /^(?:\/[A-Za-z0-9_-]+)*\/brand\/legal\/privacy$/u;
const MOST_HOURS = 720;

const taken = (
  value: Value | undefined,
  shape: RegExp,
  longest: number
): string | null =>
  typeof value === "string" && value.length <= longest && shape.test(value)
    ? value
    : null;

/** What a server's answer, or what was kept of it, says. Each part that can't be used counts as not said. */
export const serverContact = (said: Value | undefined): Contact => {
  const support = obj(at(obj(said), "support"));
  const legal = obj(at(obj(said), "legal"));
  return {
    email: taken(at(support, "email"), EMAIL, LONGEST_EMAIL),
    page: taken(at(support, "url"), PAGE, LONGEST_PAGE),
    privacy: taken(at(legal, "privacy"), PRIVACY, LONGEST_PAGE),
  };
};

/** How a contact is written on this phone: as the server says it, to be checked again when it is read. */
export const contactText = ({ email, page, privacy }: Contact): string =>
  JSON.stringify({ legal: { privacy }, support: { email, url: page } });

/** Null: that server never answered this phone, as far as it knows. */
export const keptContact = (text: string | null): Contact | null => {
  if (text === null) {
    return null;
  }
  try {
    const said = parseJSON(text);
    return obj(said) === undefined ? null : serverContact(said);
  } catch {
    return null;
  }
};

export const sameContact = (a: Contact | null, b: Contact | null): boolean =>
  a?.email === b?.email && a?.page === b?.page && a?.privacy === b?.privacy;

/** `publisher` of config/product.json, where what is empty was not given. */
export const publisherOf = (said: Value | undefined): Publisher => {
  const given = obj(said);
  const hours = at(given, "answerHours");
  return {
    answerHours:
      typeof hours === "number" &&
      Number.isInteger(hours) &&
      hours > 0 &&
      hours <= MOST_HOURS
        ? hours
        : null,
    email: taken(at(given, "supportEmail"), EMAIL, LONGEST_EMAIL),
    page: taken(at(given, "supportUrl"), PAGE, LONGEST_PAGE),
    privacy: taken(at(given, "privacyUrl"), PAGE, LONGEST_PAGE),
  };
};

/**
 * The support of a server is whole: with an e-mail or a page of its own, nothing of the publisher's is used for it, so
 * what is said in a company's conversations never goes to someone else. Nor is it used before the server has answered
 * once, when it may have its own. The company keeps no promise it didn't make. The policy is the server's when it has one.
 */
export const waysOut = (
  { contact, origin }: { contact: Contact | null; origin: string },
  publisher: Publisher
): Ways => {
  const givesNone =
    contact !== null && contact.email === null && contact.page === null;
  const { email, page } = givesNone ? publisher : (contact ?? NO_CONTACT);
  const isPromised = givesNone && (email !== null || page !== null);
  return {
    answerHours: isPromised ? publisher.answerHours : null,
    email,
    page,
    privacy:
      contact === null || contact.privacy === null
        ? publisher.privacy
        : `${origin.replace(/\/+$/u, "")}${contact.privacy}`,
  };
};
