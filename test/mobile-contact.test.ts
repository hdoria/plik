// Who answers people on a server (docs/branding.md#who-answers): the phone apps take from /brand.json what the page takes,
// and refuse what it refuses. Each app goes through the same cases, in its own Contact tests.
import { expect, test } from "vitest";

import CASES from "../mobile/contact-cases.json";
import { defaultBrand, readPublicBrand } from "../src/shared/brand";

test.each(CASES.servers)(
  "the page takes the same of $why",
  ({ said, takes }) => {
    const { legal, support } = readPublicBrand({ ...defaultBrand(), ...said });
    expect({
      email: support.email,
      page: support.url,
      privacy: legal.privacy,
    }).toStrictEqual({
      email: takes.email,
      page: takes.page,
      privacy: takes.privacy,
    });
  }
);
