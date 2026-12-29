// The buttons that open the window before a call (CallButton and CallCard), with that window over them, for a browser to
// press their keys (test/call-open-enter-browser.test.ts). The camera was left on, so the window asks for it as it opens.
// With `?card`, someone is in the call already.
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";

import { keepWants } from "../../src/renderer/src/call-devices";
import { openedWithCalls } from "../../src/renderer/src/calls";
import { CallPreview } from "../../src/renderer/src/components/CallPreview";
import {
  CallButton,
  CallCard,
} from "../../src/renderer/src/components/ConversationCall";
import { setServed } from "../../src/renderer/src/served";
import { openDialog, useStore } from "../../src/renderer/src/store";
import { setLang } from "../../src/shared/lang";
import type { Conversation } from "../../src/shared/types";

const sales: Conversation = {
  id: "sales",
  kind: "channel",
  members: [],
  name: "sales",
};

// How many times the window asked for the camera: once each time it opened.
const opening = { asked: 0 };
export type CallOpenEnter = typeof opening;
Object.assign(window, { opening });
navigator.mediaDevices.getUserMedia = async () => {
  opening.asked += 1;
  return await Promise.resolve(new MediaStream());
};

const Page = (): ReactNode => {
  const isOpen = useStore((s) => s.dialog?.kind === "call");
  return (
    <>
      <CallButton conversation={sales} />
      <CallCard conversationId={sales.id} />
      {isOpen && (
        <CallPreview
          conversation={sales}
          onClose={() => {
            openDialog(null);
          }}
        />
      )}
    </>
  );
};

setLang("en");
keepWants({ camera: true, microphone: false });
setServed({
  postgres: {
    agents: { manage: false, service: "available" },
    boardReplies: [],
    methods: ["declineCall", "joinCall", "leaveCall", "startCall"],
    pendingDms: [],
  },
});
if (new URLSearchParams(location.search).has("card")) {
  openedWithCalls([
    {
      conversationId: sales.id,
      id: "call-sales",
      people: [{ id: "fern", joinedAt: 1 }],
      startedAt: 1,
      startedBy: "fern",
    },
  ]);
}
const host = document.querySelector("#root");
if (host) {
  createRoot(host).render(<Page />);
}
