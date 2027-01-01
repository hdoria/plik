// A picked file, and the import of what the page shows of it (AgentTransfer.tsx).
import { useRef, useState } from "react";

import { AGENT_FILE_CHANGED } from "../../../shared/agent-transfer";
import type {
  AgentFileImport,
  AgentFilePreview,
} from "../../../shared/agent-transfer";
import { call } from "../rpc";
import { Refused } from "../rpc-errors";
import type { AgentFilePicked } from "./AgentTransfer";

// `bring` takes no more and no less than `preview`. When what may come in changed
// since, the server turns it down, and `preview` is what it is now, for another yes.
export const useAgentFile = ({
  preview: first,
  text,
}: AgentFilePicked): {
  bring: (setup?: { first: true }) => Promise<AgentFileImport>;
  preview: AgentFilePreview;
} => {
  const [preview, setPreview] = useState(first);
  // One id for this file as it was picked: tried again after an answer that got
  // lost, the server makes nothing twice.
  const clientId = useRef<string>(undefined);
  return {
    bring: async (setup) => {
      clientId.current ??= crypto.randomUUID();
      try {
        return await call("importAgentFile", {
          clientId: clientId.current,
          plan: preview.plan,
          text,
          whole: true,
          ...setup,
        });
      } catch (error) {
        if (error instanceof Refused && error.code === AGENT_FILE_CHANGED) {
          setPreview(await call("previewAgentFile", { text, whole: true }));
        }
        throw error;
      }
    },
    preview,
  };
};
