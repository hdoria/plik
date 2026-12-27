// What can be done with one row of a list, as an icon. The action's name shows on hover and on keyboard focus, in the
// same tip a long choice has (Select.tsx). Where nothing hovers it is written beside the icon, before anyone presses it.
import { useLayoutEffect, useRef, useState } from "react";
import type { MouseEvent, ReactNode } from "react";
import { createPortal } from "react-dom";

import { Icon } from "./ui";
import type { IconName } from "./ui";

import "../row-action.css";

const EDGE = 8;
const within = (at: number, room: number): number =>
  Math.round(Math.max(EDGE, Math.min(at, room - EDGE)));

// Under the button, or over it at the end of the window, and never past a side.
function Tip({
  button,
  children,
}: {
  button: HTMLElement;
  children: string;
}): ReactNode {
  const tip = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const place = (): void => {
      if (!tip.current) {
        return;
      }
      const over = button.getBoundingClientRect();
      const { height, width } = tip.current.getBoundingClientRect();
      const below = over.bottom + EDGE;
      const top =
        below + height + EDGE <= window.innerHeight
          ? below
          : over.top - EDGE - height;
      const left = over.left + over.width / 2 - width / 2;
      tip.current.style.left = `${within(left, window.innerWidth - width)}px`;
      tip.current.style.top = `${within(top, window.innerHeight - height)}px`;
    };
    place();
    // The keyboard brings a row into view as it reaches it.
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [button]);
  // The button's own name already says it to a screen reader.
  return createPortal(
    <span
      aria-hidden="true"
      className="select__tooltip row-action__tip"
      data-visible="true"
      ref={tip}
    >
      {children}
    </span>,
    document.body
  );
}

export function RowAction({
  danger = false,
  disabled = false,
  icon,
  label,
  name,
  onClick,
  waiting = false,
}: {
  // It takes something away: the last of its row, set apart and in red.
  danger?: boolean;
  disabled?: boolean;
  icon: IconName;
  // The action alone, as it is shown.
  label: string;
  // The action and whose it is, as a screen reader hears it. It holds the label, for who asks for it by voice.
  name: string;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  // Under way, and still holding the keyboard's place.
  waiting?: boolean;
}): ReactNode {
  const [over, setOver] = useState<HTMLElement | null>(null);
  const hide = (): void => {
    setOver(null);
  };
  return (
    <>
      <button
        aria-disabled={waiting || undefined}
        aria-label={name}
        className={`icon-btn row-action ${danger ? "row-action--danger" : ""}`}
        disabled={disabled}
        onBlur={hide}
        onClick={(event) => {
          hide();
          onClick(event);
        }}
        onFocus={({ currentTarget }) => {
          if (currentTarget.matches(":focus-visible")) {
            setOver(currentTarget);
          }
        }}
        onKeyDown={({ key }) => {
          if (key === "Escape") {
            hide();
          }
        }}
        onPointerEnter={({ currentTarget, pointerType }) => {
          if (pointerType !== "touch") {
            setOver(currentTarget);
          }
        }}
        onPointerLeave={({ currentTarget }) => {
          // The keyboard is still there.
          if (!currentTarget.matches(":focus-visible")) {
            hide();
          }
        }}
        type="button"
      >
        <Icon name={icon} />
        <span className="row-action__label">{label}</span>
      </button>
      {over && <Tip button={over}>{label}</Tip>}
    </>
  );
}
