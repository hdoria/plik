// Words that change by themselves in the field the person is in, as when they came from another device: the browser takes
// the caret to the end of them, and this leaves it where it was. A caret at the end, and the end of what was selected, go
// along with the end.
import { Component } from "react";
import type { RefObject } from "react";

type Field = HTMLInputElement | HTMLTextAreaElement;
interface Props {
  fields: RefObject<Field | null>[];
}
interface Caret {
  end: number;
  field: Field;
  start: number;
  text: string;
}

// oxlint-disable-next-line react/prefer-function-component -- React tells only classes when the page is about to change
export class KeepCaret extends Component<Props> {
  override getSnapshotBeforeUpdate(): Caret | null {
    const field = this.props.fields.find(
      ({ current }) => current !== null && current === document.activeElement
    )?.current;
    return field
      ? {
          end: field.selectionEnd ?? 0,
          field,
          start: field.selectionStart ?? 0,
          text: field.value,
        }
      : null;
  }

  // oxlint-disable-next-line eslint/class-methods-use-this -- React asks for it beside the one above
  override componentDidUpdate(
    _props: Props,
    _state: unknown,
    was: Caret | null
  ): void {
    if (!was || was.field.value === was.text) {
      return;
    }
    const { length } = was.field.value;
    const now = (place: number): number =>
      place === was.text.length ? length : Math.min(place, length);
    was.field.setSelectionRange(now(was.start), now(was.end));
  }

  // oxlint-disable-next-line eslint/class-methods-use-this -- it shows nothing
  override render(): null {
    return null;
  }
}
