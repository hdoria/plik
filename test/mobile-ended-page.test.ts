import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it, test } from "vitest";

// The system can end the server's page in the phone apps. The iPhone's screens have no tests, so this reads their
// source: when it comes back, and where, is in the tests of the core (ReturningPageTests.swift). What Android does is
// in mobile/android/src/screens/__tests__/EndedPage.test.ts.

const root = path.join(import.meta.dirname, "..");
const read = (file: string): string =>
  readFileSync(path.join(root, file), "utf-8");
const [screen = "", page = ""] = read("mobile/ios/Tucano/WebView.swift").split(
  "private struct Page: UIViewRepresentable {"
);

const WORDS = "Esta página fechou e não voltou sozinha.";

/** The lines of a function of the page, from its first to the brace that closes it, without the comments. */
const body = (start: string): string[] => {
  const [, after = ""] = page.split(`${start} {\n`);
  const [lines = ""] = after.split("\n        }\n");
  return lines
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => !line.startsWith("//"));
};

describe("the server's page on the iPhone", () => {
  it("comes back when the system ends it, and nothing of it is offered meanwhile", () => {
    expect(
      body("func webViewWebContentProcessDidTerminate(_ web: WKWebView)")
    ).toStrictEqual([
      "guard page.ended(on: web.backForwardList.currentItem?.url, at: .now) else { return }",
      "parent.onShown(nil)",
      "comeBack()",
    ]);
  });

  it("is signed in again with the key there is now, or doesn't come back", () => {
    expect(body("private func comeBack()")).toStrictEqual([
      "guard let web, let address = page.address else { return }",
      "if page.stopped { return parent.onStopped(address) }",
      "guard page.returns() else { return }",
      "guard let token = parent.key() else { return parent.onStopped(address) }",
      "returning = true",
      "signInAndLoad(web, token)",
    ]);
    expect(screen).toContain("key: { servers.token(for: server) }");
    expect(page).toContain(".value: token,");
  });

  it("loads in its place, and opens where it was going if it never showed", () => {
    expect(body("private func load(_ web: WKWebView)")).toStrictEqual([
      "refused = false",
      "if hasPage { web.reload() } else { web.load(URLRequest(url: parent.start)) }",
    ]);
  });

  it("says it didn't come back when it can't be reached, and not only the first time", () => {
    expect(
      body(
        "func webView(_ web: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error)"
      )
    ).toStrictEqual([
      "let error = error as NSError",
      'let went = (error.domain == NSURLErrorDomain && error.code == NSURLErrorCancelled && !refused) || (error.domain == "WebKitErrorDomain" && error.code == 102)',
      "if returning, !went, let address = page.address { parent.onStopped(address) }",
    ]);
    expect(page).toContain("returning = parent.again\n");
    // Someone else's computer at the address of the one at home: WebKit says that load was cancelled.
    expect(page).toContain(
      "if answer.0 == .cancelAuthenticationChallenge { refused = true }"
    );
    expect(screen).toContain("again: asked != nil,");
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
    expect(page).toContain("func left() { page.away = true }");
    expect(page).toContain("func cameBack() { page.away = false; comeBack() }");
    expect(page).toContain(
      "away: UIApplication.shared.applicationState == .background)"
    );
  });

  it("knows when it shows, and when a file came in its place", () => {
    expect(
      body(
        "func webView(_ web: WKWebView, didCommit navigation: WKNavigation!)"
      )
    ).toStrictEqual([
      "(hasPage, returning) = (true, false)",
      "page.shows(at: .now)",
      "if let url = web.url { parent.onShown(url) }",
    ]);
    expect(body("private func began(_ download: WKDownload)")).toStrictEqual([
      "guard parent.files.asks(download, for: download.originalRequest?.url, stop: { self.stop(download) }) else { return download.cancel { _ in } }",
      "download.delegate = self",
      "if !hasPage { page.downloads() }",
    ]);
    expect(
      page.split("didBecome download: WKDownload) { began(download) }")
    ).toHaveLength(3);
  });
});

test("both apps say the same when it doesn't come back, aloud too, and open it again when asked", () => {
  expect(screen).toContain(`Label("${WORDS}"`);
  expect(screen).toContain(
    `.onAppear { UIAccessibility.post(notification: .announcement, argument: String(localized: "${WORDS}")) }`
  );
  expect(screen).toContain('Button("Tentar de novo") {');
  expect(screen).toContain(
    "if servers.token(for: server) != nil { (asked, self.stopped) = (stopped, nil) }"
  );
  expect(screen).toContain("start: asked ?? start ?? ");
  expect(screen).toContain("onStopped: { stopped = $0 })");
  expect(read("mobile/android/src/screens/WebView.tsx")).toContain(
    `title={t('${WORDS}')}`
  );
});
