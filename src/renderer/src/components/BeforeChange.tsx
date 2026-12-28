// Tells when what is around it is about to be drawn again, with the page still as the person sees it. An effect comes
// too late for that: the page has changed by then.
import { Component } from "react";

interface Props {
  onChange: () => void;
}

// oxlint-disable-next-line react/prefer-function-component -- React tells it to classes only
export class BeforeChange extends Component<Props> {
  override getSnapshotBeforeUpdate(): null {
    this.props.onChange();
    return null;
  }

  // oxlint-disable-next-line eslint/class-methods-use-this -- React asks for it beside the one above
  override componentDidUpdate(): void {
    // Nothing is left to do by then.
  }

  // oxlint-disable-next-line eslint/class-methods-use-this -- it shows nothing
  override render(): null {
    return null;
  }
}
