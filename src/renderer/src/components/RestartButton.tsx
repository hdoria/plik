// The button that restarts the desktop app into its new version, in each place that has one. The app answers it with a
// question of its own, outside the page, with "Restart now" already chosen (askToRestart, src/main/index.ts).
import { useRef } from "react";
import type { KeyboardEvent, ReactNode } from "react";

const ask = (): void => {
  window.tucano.installUpdate();
};

export function RestartButton({
  children,
  className,
}: {
  children: ReactNode;
  className: string;
}): ReactNode {
  // Enter asks as it is let go, like Space: held down, it would go on to answer the app's question. The connection page
  // asks that way too (src/main/connect-page.ts).
  const isPressed = useRef(false);
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Enter") {
      return;
    }
    // Not the click that each repeat of it makes.
    event.preventDefault();
    if (!event.repeat) {
      isPressed.current = true;
    }
  };
  // Only its own: whoever types fast may let Tab go with Enter already down.
  const onKeyUp = (event: KeyboardEvent): void => {
    if (event.key === "Enter" && isPressed.current) {
      isPressed.current = false;
      ask();
    }
  };
  const onBlur = (): void => {
    isPressed.current = false;
  };
  return (
    <button
      className={className}
      onBlur={onBlur}
      onClick={ask}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      type="button"
    >
      {children}
    </button>
  );
}
