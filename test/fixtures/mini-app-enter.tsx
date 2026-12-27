// A mini app in the window, with a core that asks for the yes before anything is
// sent, for a browser to press its keys (test/mini-app-enter-browser.test.ts).
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { MiniAppFrame } from "../../src/renderer/src/components/MiniApp";
import { connect } from "../../src/renderer/src/rpc";
import { setLang } from "../../src/shared/lang";
import type { MiniApp } from "../../src/shared/types";

const app: MiniApp = {
  agentId: "fin",
  conversationId: "dm",
  createdAt: 1,
  id: "ap1",
  messageId: "m1",
  title: "Cobranças",
  tools: [
    { connectorId: "asaas", name: "send", tool: "send_reminder", write: true },
  ],
  updatedAt: 1,
  version: 1,
  versionId: "11111111-1111-1111-1111-111111111111",
};

interface Asked {
  id: number;
  params: { confirmed?: boolean };
}
Object.assign(window.tucano, {
  connect: () => {
    const { port1: core, port2: port } = new MessageChannel();
    core.addEventListener("message", ({ data }: MessageEvent<Asked>) => {
      const result =
        data.params.confirmed === true
          ? { ok: true, result: "sent" }
          : { confirm: true, error: "", ok: false };
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- A port has no origin: that is for a window.
      core.postMessage({ id: data.id, result });
    });
    core.start();
    window.postMessage("core:port", "*", [port]);
  },
});

setLang("pt");
await connect(() => {
  /* Nothing happens in the core. */
});
const host = document.querySelector("#root");
if (host) {
  createRoot(host).render(
    <StrictMode>
      <MiniAppFrame app={app} />
    </StrictMode>
  );
}
