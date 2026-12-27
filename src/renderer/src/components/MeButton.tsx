// Whose window this is, at the rail's foot (Rail.tsx): my own face. It opens a
// menu that says who I am and on which server, with my profile and the way out
// of the account. Alone on a computer there is no one to tell apart.
import { useCallback, useState } from "react";
import type { MouseEvent, ReactNode } from "react";

import { L } from "../../../shared/lang";
import { workspaceLabel } from "../../../shared/workspaces";
import { serves } from "../served";
import { canSignOut, signOutHere } from "../sign-out-here";
import {
  initials,
  navigate,
  peoplePageServed,
  setTab,
  teamMode,
  useStore,
  windowless,
  youPerson,
} from "../store";
import { ContextMenu } from "./Dialogs";
import type { MenuItem, MenuState } from "./Dialogs";
import { RailButton } from "./RailButton";
import { MeAvatar } from "./ui";

// My name and picture are in Settings, or on the people's page where the
// settings aren't served.
const openProfile = (): void => {
  if (serves("updateSettings")) {
    setTab("settings", "pessoas");
    navigate({ kind: "settings" });
  } else {
    navigate({ kind: "people" });
  }
};

const menuItems = (): MenuItem[] => {
  const items: MenuItem[] = [];
  if (serves("updateSettings") || peoplePageServed()) {
    items.push({
      icon: "user",
      label: L("ui.rail.yourProfile"),
      onClick: openProfile,
    });
  }
  if (canSignOut()) {
    if (items.length > 0) {
      items.push("separator");
    }
    items.push({
      icon: "exit",
      label: L("ui.account.signOut2"),
      onClick: signOutHere,
    });
  }
  return items;
};

export const MeButton = (): ReactNode => {
  const me = useStore(youPerson);
  const team = useStore(teamMode);
  const server = useStore((s) => workspaceLabel(s.settings));
  const [menu, setMenu] = useState<MenuState>(null);
  const closeMenu = useCallback(() => {
    setMenu(null);
  }, []);
  const items = menuItems();
  if (!me || !team || items.length === 0) {
    return null;
  }
  const face = (size: number): ReactNode => (
    <MeAvatar initials={initials(me.name)} picture={me.picture} size={size} />
  );
  const handleOpen = (e: MouseEvent<HTMLButtonElement>): void => {
    if (menu) {
      closeMenu();
      return;
    }
    const from = e.currentTarget;
    const at = from.getBoundingClientRect();
    const where = windowless() ? [server, window.location.host] : [server];
    setMenu({
      from,
      head: {
        lines: where.filter(Boolean),
        picture: face(32),
        title: me.name,
      },
      items,
      x: at.right + 6,
      y: at.top,
    });
  };
  return (
    <>
      <RailButton
        className="rail__me"
        hint={L("ui.rail.yourAccount")}
        label={me.name}
        menuOpen={menu !== null}
        onClick={handleOpen}
        onMouseDown={(e) => {
          // The open menu closes on a press anywhere else, and the click that
          // follows would open it again.
          if (menu) {
            e.stopPropagation();
          }
        }}
      >
        {face(28)}
      </RailButton>
      <ContextMenu menu={menu} onClose={closeMenu} />
    </>
  );
};
