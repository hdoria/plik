import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

// What a page of the server's downloads in the iPhone app. Its screens have no tests, so this reads their source: what is
// offered, when, and what is said of what didn't come is in the tests of the core (PageFilesTests.swift). What Android
// does is in mobile/android/src/screens/__tests__/PageDownloads.test.ts.

const read = (file: string): string =>
  readFileSync(
    path.join(import.meta.dirname, "../mobile/ios/Tucano", file),
    "utf-8"
  );
const page = read("WebView.swift");

/** The lines of a function of the page, from its first to the brace that closes it, without the comments. */
const body = (start: string, indent = 8): string[] => {
  const [, after = ""] = page.split(`${start} {\n`);
  const [lines = ""] = after.split(`\n${" ".repeat(indent)}}\n`);
  return lines
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => !line.startsWith("//"))
    .map((line) => line.replace(/ \/\/ .*$/u, ""));
};

describe("a file the server's page downloads on the iPhone", () => {
  it("is never what the server says in its place", () => {
    expect(
      body(
        "func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String) async -> URL?"
      ).slice(0, 5)
    ).toStrictEqual([
      "if let no = NotSaved(download: response, server: parent.server.origin) {",
      "download.delegate = nil",
      "ended(download, .failure(no))",
      "return nil",
      "}",
    ]);
  });

  // The agents taken out, the team, SKILL.md and the original of a wiki source: the page has each at a blob: address, which is
  // nowhere to go to, and the name it gave is the one the system suggests.
  it("is also one the page made by itself, downloaded before its address is judged, with its name", () => {
    const policy = body(
      "func webView(_ web: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy"
    );
    const download = policy.indexOf(
      "if action.shouldPerformDownload { return .download }"
    );
    expect(download).toBeGreaterThan(0);
    expect(
      policy.indexOf(
        "switch Navigation.decide(url, server: parent.server.origin) {"
      )
    ).toBeGreaterThan(download);
    expect(
      body(
        "func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String) async -> URL?"
      )
    ).toContain("let file = dir.appendingPathComponent(suggestedFilename)");
  });

  it("leaves no half of it, and says why it stopped", () => {
    expect(
      body(
        "func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?)"
      )
    ).toStrictEqual([
      "if let half = downloads.removeValue(forKey: ObjectIdentifier(download)) { ExportFile.erase(half.deletingLastPathComponent()) }",
      "ended(download, NotSaved(download: error, at: download.originalRequest?.url, server: parent.server.origin).map { .failure($0) })",
    ]);
  });

  it("comes also when another page takes the place of the one that asked, and stops with Fechar", () => {
    expect(
      body(
        "private func ended(_ download: WKDownload, _ end: Result<URL, NotSaved>?)"
      )
    ).toStrictEqual([
      "parent.files.ends(end, of: download, tell: parent.onLost)",
      "if !gone, !hasPage, let address = download.originalRequest?.url { parent.onShown(address) }",
    ]);
    expect(page).toContain(
      "static func dismantleUIView(_ web: WKWebView, coordinator: Coordinator) { coordinator.gone = true }"
    );
    expect(body("private func began(_ download: WKDownload)")[0]).toBe(
      "guard parent.files.asks(download, for: download.originalRequest?.url, stop: { self.stop(download) }) else { return download.cancel { _ in } }"
    );
    expect(body("private func stop(_ download: WKDownload)")).toStrictEqual([
      "download.delegate = nil",
      "let half = downloads.removeValue(forKey: ObjectIdentifier(download))",
      "download.cancel { _ in if let half { ExportFile.erase(half.deletingLastPathComponent()) } }",
    ]);
  });

  it.each([
    ["a page opened from a conversation", "Artifacts.swift", "ServerPage"],
    ["the full page and its preview", "Root.swift", "ServerWindow"],
  ])(
    "is offered over %s, which says why one didn't come and nothing after Fechar",
    (_, file, name) => {
      const [, after = ""] = read(file).split(`struct ${name}: View {\n`);
      const [screen = ""] = after.split("\n}\n");
      expect(screen).toContain("@State private var files = PageFiles()");
      expect(screen).toMatch(
        /ServerWebView\([^\n]*files: files,[^\n]* onLost: \{ store\.problem = \$0\.why \}\)/u
      );
      expect(screen).toMatch(
        /\.sheet\(item: \$files\.offered, onDismiss: (?:takeOut|\{ files\.next\(\) \})\) \{ file in ShareSheet\(items: \[file\]\)/u
      );
      expect(screen).toMatch(
        /Button\("Fechar"\) \{\n(?: +saver\.close\(\)\n)? +files\.close\(\)\n +(?:dismiss|onClose)\(\)\n/u
      );
      expect(screen).toMatch(/\n +\.holds\(files, store\)\n/u);
    }
  );

  it("is of who has the page open, signed in", () => {
    expect(
      body("func holds(_ files: PageFiles, _ store: Store) -> some View", 4)
    ).toStrictEqual([
      "onAppear { files.open() }",
      ".onDisappear { if files.offered == nil { files.close() } }",
      ".onChange(of: store.phase) { if $1 == .signedOut { files.close() } else if $0 == .signedOut { files.open() } }",
    ]);
    expect(read("Artifacts.swift")).toContain(
      ".onChange(of: store.phase) { if $1 == .signedOut { saver.close() } }"
    );
  });

  it("has the full page and the preview over it in a window each", () => {
    const [, after = ""] = read("Root.swift").split(
      "struct FullTucano: View {\n"
    );
    const [full = ""] = after.split("\n}\n");
    expect(full).toContain(
      "ServerWindow(server: server, onOpenWindow: { preview = $0 }, onClose: onClose)"
    );
    expect(full).toMatch(
      /\.sheet\(item: \$preview\) \{ url in\n +NavigationStack \{\n +ServerWindow\(server: server, start: url\) \{ preview = nil \}/u
    );
    expect(read("Root.swift").match(/ServerWebView\(/gu)).toHaveLength(1);
  });
});
