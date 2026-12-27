// A double click, as systems count one: a press this soon after another, at the
// same place. A finger needs more room than a mouse to fall twice on it.
const SOON_MS = 500;
const NEAR_PX = 40;
// What moves less than this is still where it was: a button may go down a little
// under the finger. What comes up to the place of another moves a row at least.
const STILL_PX = 8;
// The page hears the click of a tap this soon after its press, by its own clock:
// when it is busy, the two wait for it together.
const CLICKS_MS = 2000;

type Place = Pick<MouseEvent, "clientX" | "clientY">;
type Press = Place & Pick<PointerEvent, "timeStamp">;
const isWithin = (px: number, one: Place, other: Place): boolean =>
  Math.hypot(one.clientX - other.clientX, one.clientY - other.clientY) <= px;

// The presses that make a double click so far: when and where the last one was,
// what the first one fell on, and what else a finger could reach then.
interface Burst extends Press {
  began: EventTarget | null;
  // When the page heard of the last one, by the clock of the page.
  heardAt: number;
  // Whether the last one is a finger's, and not the first.
  isTapAgain: boolean;
  reached: Map<Element, Place>;
}
let burst: Burst | undefined;

const isPartOf = (last: Burst | undefined, press: Press): last is Burst =>
  last !== undefined &&
  press.timeStamp - last.timeStamp <= SOON_MS &&
  isWithin(NEAR_PX, last, press);

const holds = (el: Element, target: EventTarget | null): boolean =>
  target instanceof Node && el.contains(target);
// By its middle, which stays where it is when the finger makes a button smaller.
const placeOf = (el: Element): Place => {
  const { height, left, top, width } = el.getBoundingClientRect();
  return { clientX: left + width / 2, clientY: top + height / 2 };
};

// How far from the finger to look, both ways: to the end of its reach, in steps that
// miss no button.
const STEPS = [-40, -24, -8, 8, 24, 40];

// What the next press could fall on, and where each is. Only what is in sight, not
// what a window covers, which may close with this press. It looks around the finger
// alone, as a long conversation has thousands of buttons.
const reachedFrom = ({ clientX, clientY }: Place): Map<Element, Place> => {
  const reached = new Map<Element, Place>();
  for (const across of STEPS) {
    for (const down of STEPS) {
      const el = document
        .elementFromPoint(clientX + across, clientY + down)
        ?.closest("button, input, label");
      if (el && !reached.has(el)) {
        reached.set(el, placeOf(el));
      }
    }
  }
  return reached;
};

// Whether a tap this soon and this near is still one of its own: from one thing to
// another, which was there to be read when the burst began and has not moved since.
// That is how a person goes fast down a list whose rows are close to each other.
// The first has to be known: Safari gives a tap beside a button to that button, and
// the press alone doesn't say to which.
const isOnNext = (
  { began, reached }: Burst,
  target: EventTarget | null
): boolean => {
  const from = [...reached.keys()].filter((el) => holds(el, began));
  return (
    from.length > 0 &&
    [...reached].some(
      ([el, place]) =>
        holds(el, target) &&
        !from.includes(el) &&
        isWithin(STILL_PX, placeOf(el), place)
    )
  );
};

const hear = (press: PointerEvent): void => {
  const { clientX, clientY, pointerType, target, timeStamp } = press;
  const isTap = pointerType === "touch" || pointerType === "pen";
  const last =
    isPartOf(burst, press) && !isOnNext(burst, target) ? burst : undefined;
  burst = {
    began: last ? last.began : target,
    clientX,
    clientY,
    heardAt: performance.now(),
    isTapAgain: isTap && last !== undefined,
    reached:
      last?.reached ?? (isTap ? reachedFrom(press) : new Map<Element, Place>()),
    timeStamp,
  };
};
// Follows the presses anywhere on the page, from the start: by the time something
// asks about one, the one before is gone. It comes before what a press falls on,
// which may keep it to itself, and never holds the page from scrolling.
if (typeof document !== "undefined") {
  document.addEventListener("pointerdown", hear, {
    capture: true,
    passive: true,
  });
}

// Whether a click, as the page hears it, comes from a tap that goes on from the one
// before. A screen reader or a spoken command may also say it is a first click, at
// the middle of the button: with no press, it is not of the last tap, and with one,
// it comes much later than a second tap.
export const isTapAgain = (click: Place): boolean =>
  burst?.isTapAgain === true &&
  isWithin(NEAR_PX, burst, click) &&
  performance.now() - burst.heardAt <= CLICKS_MS;

// Whether a press belongs to a double click that began outside `here`, on what
// was at that place before. For what acts as soon as it is pressed: a press
// doesn't say which click it is, as the click of a mouse does (repeat-click.ts).
// Asked again as the same press goes on, it answers the same.
export const beganElsewhere = (
  press: Press,
  here: Element | null | undefined
): boolean =>
  isPartOf(burst, press) &&
  !(burst.began instanceof Node && here?.contains(burst.began) === true);
