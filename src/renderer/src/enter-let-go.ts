// Enter on a button that the desktop app answers with a question of its own, outside the page. The question opens with one
// of its buttons already chosen, the yes or the no, and an Enter still down would go on to press it before anyone reads the
// question. So Enter presses the button as it is let go, like Space. The connection page does the same (asLetGo,
// src/main/connect-page.ts).
import { useRef } from "react";
import type { KeyboardEvent } from "react";

interface EnterKeys {
  onBlur: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
  onKeyUp: (event: KeyboardEvent<HTMLButtonElement>) => void;
}

export const useEnterLetGo = (): EnterKeys => {
  const isPressed = useRef(false);
  return {
    onBlur: () => {
      isPressed.current = false;
    },
    onKeyDown: (event) => {
      // A Mac never says that a key was let go with Cmd down: that one acts as it goes down, once.
      if (event.key !== "Enter" || (event.metaKey && !event.repeat)) {
        return;
      }
      // Not the click that each repeat of it makes.
      event.preventDefault();
      if (!event.repeat) {
        isPressed.current = true;
      }
    },
    // Only its own: whoever types fast may let Tab go with Enter already down.
    onKeyUp: (event) => {
      if (event.key === "Enter" && isPressed.current) {
        isPressed.current = false;
        event.currentTarget.click();
      }
    },
  };
};
