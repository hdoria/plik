// What may answer here, for the pickers of whoever manages agents (AgentAi.tsx,
// RoutineModel.tsx). Read again each time the connected providers change.
import { useEffect, useState } from "react";

import type { AiOptions } from "../../../shared/ai-providers";
import { call } from "../rpc";
import { useStore } from "../store";

export function useAiOptions(): { failed: boolean; options: AiOptions | null } {
  const rev = useStore((s) => s.aiRev);
  const [options, setOptions] = useState<AiOptions | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    const read = async (): Promise<void> => {
      try {
        const found = await call("aiOptions");
        if (live) {
          setOptions(found);
          setFailed(false);
        }
      } catch {
        if (live) {
          setFailed(true);
        }
      }
    };
    read().catch(() => {
      setFailed(true);
    });
    return () => {
      live = false;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- it says the list is old
  }, [rev]);
  return { failed, options };
}
