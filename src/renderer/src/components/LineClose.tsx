// The X of a line over the field of a conversation, about a reply that came to nothing (PostgresAgents.tsx, LeadOut.tsx).
import type { ReactNode } from "react";

import { L } from "../../../shared/lang";
import { closeOverField } from "../keep-keyboard";
import { isRepeat } from "../repeat-click";
import { Icon } from "./ui";

export const LineClose = ({ onClose }: { onClose: () => void }): ReactNode => (
  <button
    aria-label={L("ui.postgresAgents.dismiss")}
    className="icon-btn icon-btn--sm"
    onClick={(click) => {
      // Not the second one of a double click, as in ownClick: the next line came up under it.
      if (!isRepeat(click)) {
        closeOverField(onClose, click);
      }
    }}
    title={L("ui.postgresAgents.dismiss")}
    type="button"
  >
    <Icon name="x" size={12} />
  </button>
);
