import { useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";

import { Icon } from "../ui";
import type { IconName } from "../ui";
import { useNextFocus } from "./use-next-focus";

interface EditRowProps {
  color: string;
  // What the row says when there is no value.
  empty?: string;
  icon: IconName;
  save: (text: string) => void;
  sub?: string;
  title: string;
  value: string;
}

// The Enter that kept what was typed gives the row the focus. Still held down, it
// would open the field again.
const pressOnce = (event: KeyboardEvent): void => {
  if (event.key === "Enter" && event.repeat) {
    event.preventDefault();
  }
};

// A name and a chevron; a tap turns it into a field in its own place. Enter or
// leaving keeps what was typed, and Esc gives it up. From the keyboard, the focus
// goes from the row to the field and back.
export function EditRow({
  color,
  empty,
  icon,
  save,
  sub,
  title,
  value,
}: EditRowProps): ReactNode {
  // Nothing while it is a row.
  const [text, setText] = useState<string>();
  const next = useNextFocus();
  const body = (
    <>
      <span className="lv-set__icon" style={{ background: color }}>
        <Icon name={icon} size={16} />
      </span>
      <span className="lv-set__text">
        <span>{title}</span>
        {sub !== undefined && <span className="lv-muted lv-small">{sub}</span>}
      </span>
    </>
  );
  if (text === undefined) {
    return (
      <button
        className="lv-set__row"
        onClick={() => {
          setText(value);
        }}
        onKeyDown={pressOnce}
        ref={next}
        type="button"
      >
        {body}
        <span className="lv-set__value">{value || empty}</span>
        <Icon name="chevron" size={13} />
      </button>
    );
  }
  const keep = (): void => {
    const typed = text.trim();
    setText(undefined);
    if (typed !== "" && typed !== value) {
      save(typed);
    }
  };
  return (
    <div className="lv-set__row">
      {body}
      <input
        aria-label={title}
        autoFocus
        className="lv-set__input"
        maxLength={60}
        onBlur={keep}
        onChange={(event) => {
          setText(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) {
            // It ends the character being composed, not the field.
            return;
          }
          if (event.key === "Enter") {
            // The row has the focus before the browser is done with the key, which
            // would press it.
            event.preventDefault();
            // Not the one that opened the field, still held down.
            if (!event.repeat) {
              keep();
            }
          } else if (event.key === "Escape") {
            setText(undefined);
          }
        }}
        ref={next}
        value={text}
      />
    </div>
  );
}
