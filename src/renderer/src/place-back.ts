import { useEffect, useRef } from "react";
import type { RefObject } from "react";

// A button that had the keyboard's place loses it while a change goes. When the
// change doesn't go through, `T` gets it, unless the person went on elsewhere:
// what is around `T` isn't, and takes the focus of a click on a button in Safari.
export const usePlaceBack = <T extends HTMLElement>(
  busy: boolean
): RefObject<T | null> => {
  const place = useRef<T>(null);
  const was = useRef(busy);
  useEffect(() => {
    const at = document.activeElement ?? document.body;
    if (was.current && !busy && at.contains(place.current)) {
      place.current?.focus();
    }
    was.current = busy;
  }, [busy]);
  return place;
};
