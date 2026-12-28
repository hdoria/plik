import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it, test } from "vitest";

// The iPhone can end the pages that draw the agents. Its screens have no tests, so this reads their source: how many
// pages a drawing gets, one at a time and in which mood is in the tests of the core (AvatarPagesTests.swift).

const source = readFileSync(
  path.join(import.meta.dirname, "../mobile/ios/Tucano/Avatars.swift"),
  "utf-8"
);
const [still = "", live = ""] = source.split(
  "private struct LiveWebView: UIViewRepresentable {"
);

describe.each([
  ["the page of the still drawings", still, "ended(web)", "ended(web)"],
  ["the page of one that moves", live, "ended()", "failed(navigation)"],
])("%s", (_name, page, ended, failed) => {
  it("is replaced however it ends", () => {
    const navigation =
      "navigation: WKNavigation!, withError error: any Error) ";
    expect(page).toContain(
      `func webViewWebContentProcessDidTerminate(_ web: WKWebView) { ${ended} }`
    );
    for (const name of ["didFail", "didFailProvisionalNavigation"]) {
      expect(page).toContain(
        `func webView(_ web: WKWebView, ${name} ${navigation}{ ${failed} }`
      );
    }
    expect(page).toContain("web.navigationDelegate = ");
  });

  it("waits for the person to come back to the app", () => {
    for (const [name, does] of [
      ["didEnterBackground", "left"],
      ["willEnterForeground", "cameBack"],
    ]) {
      expect(page).toContain(
        `addObserver(self, selector: #selector(${does}), name: UIApplication.${name}Notification, object: nil)`
      );
    }
    expect(page).toContain("func left() { desk.away = true }");
    expect(page).toContain("func cameBack() { desk.away = false; go() }");
  });
});

test("only an error of the drawing's own says a page can't make it: any other is of a page that ended", () => {
  const [, failed = ""] = still.split(
    "} catch let error as WKError where error.code == .javaScriptExceptionOccurred {"
  );
  const lines = failed.split("\n").map((line) => line.trim());
  expect(lines[1]).toMatch(/^answered\(drawing, nil\)/u);
  expect(lines[2]).toBe("} catch {");
  expect(lines.slice(3, 5)).toContain("ended(number)");
});

test("each answer and each page that ends moves on to what still waits", () => {
  for (const step of [
    "desk.make(drawing)\n        go()",
    "desk.answered(drawing, made: false)\n        }\n        go()",
    "if page?.number == number { page = nil }\n        desk.ended(number)\n        go()",
  ]) {
    expect(still).toContain(step);
  }
});

test("what an old page still says is told apart from the one there is", () => {
  expect(still).toContain(
    "if let page, page.web === web { ended(page.number) }"
  );
  expect(still).toContain(
    "guard let page, page.web === web else { return }\n        desk.loaded(page.number)\n        go()"
  );
});

test("one that moves goes by the mood of now, and stays still when no page lasts", () => {
  expect(live).toContain(
    "context.coordinator.desk.mood = mood\n        context.coordinator.go()"
  );
  expect(live).toContain("desk.ready()\n            go()");
  expect(live).toContain(
    "desk.ended(at: .now)\n            if desk.still { parent.onStill() } else { go() }"
  );
  expect(live).toContain("if navigation === load { ended() }");
  expect(live).toContain("{ load = web?.loadHTMLString(");
  expect(still).toContain("follow: follow) { still = true }");
});
