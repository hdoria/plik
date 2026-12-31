// What shows a file of agents, over a server that answers with the file the test gives it, for a browser to read its texts
// from the keyboard (test/agent-file-text-browser.test.ts): the windows before agents come in and before a download, and
// the owner's first setup.
import { createRoot } from "react-dom/client";

import {
  ExportDialog,
  ImportAgentsDialog,
} from "../../src/renderer/src/components/AgentTransfer";
import { FileStep } from "../../src/renderer/src/components/ReadyTeam";
import { connect } from "../../src/renderer/src/rpc";
import { getState } from "../../src/renderer/src/store";
import type {
  AgentFileExport,
  AgentFilePreview,
} from "../../src/shared/agent-transfer";
import { toAgent } from "../../src/shared/agents";
import { setLang } from "../../src/shared/lang";
import type { Request } from "../../src/shared/rpc";

import "../../src/renderer/src/styles.css";

setLang("en");
const desk = toAgent(
  {
    createdAt: 1,
    handle: "desk",
    id: "a1",
    instructions: "",
    name: "Desk",
    updatedAt: 1,
    wiki: "none",
  },
  true
);
Object.assign(getState(), { agents: [desk] });

let going: AgentFileExport | undefined;
const { port1, port2 } = new MessageChannel();
port2.addEventListener("message", ({ data }: MessageEvent<Request>) => {
  port2.postMessage({
    id: data.id,
    result: data.method === "exportAgents" ? going : null,
  });
});
port2.start();
Object.assign(window, {
  tucano: {
    connect: () => {
      window.postMessage("core:port", "*", [port1]);
    },
  },
});
const nothing = (): void => undefined;
await connect(nothing);

const host = document.querySelector("#root");
const root = host && createRoot(host);
const files = {
  comes: (preview: AgentFilePreview): void => {
    root?.render(
      <ImportAgentsDialog
        onBack={nothing}
        onClose={nothing}
        onMade={nothing}
        picked={{ preview, text: "{}" }}
      />
    );
  },
  first: (preview: AgentFilePreview): void => {
    root?.render(
      <FileStep onBack={nothing} picked={{ preview, text: "{}" }} />
    );
  },
  goes: (file: AgentFileExport): void => {
    going = file;
    root?.render(<ExportDialog agent={desk} onClose={nothing} />);
  },
};
export type Files = typeof files;
Object.assign(window, { files });
