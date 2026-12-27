// The desktop is no longer what the page thinks it is: another turn, or closed.
// It asks how it is now (desks.ts).
import { L } from "../../shared/lang";
import { SaidRefusal } from "./said-refusal";

export class DeskChangedError extends SaidRefusal {
  override name = "DeskChangedError";

  constructor() {
    super(() => L("core.desks.changed"));
  }
}
