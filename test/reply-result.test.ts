import { describe, expect, it } from "vitest";

import {
  delivery,
  resultAddress,
  savedResult,
} from "../src/shared/reply-result";

const seen = {
  check: { id: "latest", passed: true, run: 2 },
  images: [
    { current: false, id: "before" },
    { current: true, id: "after" },
  ],
};
const call = (proof: unknown, more: object = {}) => ({
  name: "deliver_result",
  arguments: JSON.stringify({ proof, state: "done", title: "Ready", ...more }),
});

describe("the proof of a PostgreSQL answer", () => {
  it("uses two distinct images in order and a real step outcome", () => {
    const asked = call(
      { image: "after", image_before: "before", ran: "latest" },
      { link: "http://localhost:8080" }
    );
    const answer = delivery([asked], seen);
    expect(answer).toStrictEqual({
      text: "Ready",
      result: {
        image: "after",
        imageBefore: "before",
        run: 2,
        passed: true,
        status: "checked",
        link: "http://localhost:8080/",
      },
    });
    expect(savedResult({ ...answer?.result, stdout: "private" })).toStrictEqual(
      answer?.result
    );
    expect(delivery([asked, asked], seen)).toBeUndefined();
    expect(delivery([asked], { images: [] })).toBeUndefined();
  });

  it.each([
    {},
    null,
    { ran: "earlier" },
    { image: "before" },
    { image: "other" },
    { image_before: "before" },
    { image: "after", image_before: "after" },
    { image: "after", image_before: "other" },
    { image: "after", ran: "other" },
    { ran: "latest", passed: true },
    { not_checked: " " },
    { not_checked: 7 },
  ])("rejects missing, foreign or stale proof %j", (proof) => {
    expect(delivery([call(proof)], seen)).toBeUndefined();
  });

  it("never promotes a failed or partial check and needs a next step when stopped", () => {
    expect(
      delivery([call({ image: "after", not_checked: "No access" })], seen)
        ?.result.status
    ).toBe("unchecked");
    expect(
      delivery([call({ ran: "latest" })], {
        ...seen,
        check: { ...seen.check, passed: false },
      })?.result.status
    ).toBe("unchecked");
    expect(delivery([call({}, { state: "stopped" })], seen)).toBeUndefined();
    expect(
      delivery([call({}, { state: "stopped", needs: "Sign in" })], seen)?.result
    ).toStrictEqual({ needs: "Sign in", status: "stopped" });
    expect(
      savedResult({ status: "checked", run: 1, passed: false })
    ).toBeUndefined();
    expect(savedResult({ status: "checked" })).toBeUndefined();
  });

  it.each([
    ["javascript", "alert(1)"].join(":"),
    "file:///etc/passwd",
    "ftp://example.org/file",
    "data:text/plain,hi",
    "//example.org",
    "https://user@host",
    "https://:secret@host",
    "https://",
    "https:example.org",
    "https://a b",
    "https://host\n",
  ])("rejects %s", (link) => {
    expect(resultAddress(link)).toBeUndefined();
    expect(delivery([call({ ran: "latest" }, { link })], seen)).toBeUndefined();
    expect(savedResult({ link, status: "unchecked" })).toBeUndefined();
  });
});
