import { useEffect, useState } from "react";

import { LOOKS_AFTER_MS, OVERLAYS } from "./components/Looks";

const AGAIN_MS = 1500;
// The card is what receives someone an invite just brought (ArrivalCard.tsx).
const FIRST = `${OVERLAYS}, .arrival-card`;
const FIELD =
  'textarea, input:not([type="checkbox"], [type="radio"]), [contenteditable]';

const writing = (): boolean => {
  const field = document.activeElement?.closest(FIELD);
  if (!field) {
    return false;
  }
  const written = "value" in field ? field.value : field.textContent;
  return typeof written === "string" && written.trim() !== "";
};

// For a window that opens by itself: the app is seen as it was first, and it
// waits while another window or the card is on the screen, or the field in use
// has something written.
export const useTurn = (due: boolean, after = LOOKS_AFTER_MS): boolean => {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tryOpen = (): void => {
      if (writing() || document.querySelector(FIRST) !== null) {
        timer = setTimeout(tryOpen, AGAIN_MS);
      } else {
        setOpen(true);
      }
    };
    if (due) {
      timer = setTimeout(tryOpen, after);
    }
    return () => {
      clearTimeout(timer);
      setOpen(false);
    };
  }, [due, after]);
  return due && open;
};
