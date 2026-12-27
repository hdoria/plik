// A double click, as systems count one: a press this soon after another, at the
// same place. A finger needs more room than a mouse to fall twice on it.
const SOON_MS = 500;
const NEAR_PX = 40;

// The presses that make a double click so far: what the first one fell on, and
// when and where the last one did.
interface Burst {
  at: number;
  began: EventTarget | null;
  x: number;
  y: number;
}
let burst: Burst | undefined;

type Press = Pick<PointerEvent, "clientX" | "clientY" | "timeStamp">;
const isPartOf = (last: Burst | undefined, press: Press): last is Burst =>
  last !== undefined &&
  press.timeStamp - last.at <= SOON_MS &&
  Math.hypot(press.clientX - last.x, press.clientY - last.y) <= NEAR_PX;

const hear = (press: PointerEvent): void => {
  burst = {
    at: press.timeStamp,
    began: isPartOf(burst, press) ? burst.began : press.target,
    x: press.clientX,
    y: press.clientY,
  };
};

// Follows the presses anywhere on the page for as long as something there asks
// about them, and returns what to call when it no longer does. What a press falls
// on hears it first.
let asking = 0;
export const followPresses = (): (() => void) => {
  if (asking === 0) {
    document.addEventListener("pointerdown", hear);
  }
  asking += 1;
  return () => {
    asking -= 1;
    if (asking === 0) {
      document.removeEventListener("pointerdown", hear);
    }
  };
};

// Whether a press belongs to a double click that began outside `here`, on what
// was at that place before. For what acts as soon as it is pressed: a press
// doesn't say which click it is, as the click does (repeat-click.ts). Asked again
// as the same press goes on, once it was heard here, it answers the same.
export const beganElsewhere = (
  press: Press,
  here: Element | null | undefined
): boolean =>
  isPartOf(burst, press) &&
  !(burst.began instanceof Node && here?.contains(burst.began) === true);
