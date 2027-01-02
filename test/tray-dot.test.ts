// The dot over the tray's picture while a camera is on (src/main/tray-dot.ts).
import { describe, expect, it } from "vitest";

import { withDot } from "../src/main/tray-dot";

// All of it yellow, and nothing of it clear.
const YELLOW = [0x00, 0xd0, 0xff, 0xff];
const pictureOf = (side: number): Buffer =>
  Buffer.from(Array.from({ length: side * side }, () => YELLOW).flat());
const at = (dots: Buffer, side: number, x: number, y: number): number[] => [
  ...dots.subarray((y * side + x) * 4, (y * side + x + 1) * 4),
];

describe("the tray's picture with a camera on", () => {
  // Windows', Linux's and a Mac's.
  it.each([16, 22, 36])(
    "has a dot in its corner, apart from the drawing, %i pixels wide",
    (side) => {
      const picture = pictureOf(side);
      const drawn = withDot(picture, side);
      const middle = Math.round(side * 0.72);
      expect(at(drawn, side, middle, middle)).toStrictEqual([
        0x2b, 0x32, 0xc4, 0xff,
      ]);
      expect(at(drawn, side, 0, 0)).toStrictEqual(YELLOW);
      // Something clear goes around it.
      const clear = Array.from(
        { length: side },
        (_one, x) => at(drawn, side, x, middle)[3] ?? 0
      );
      expect(Math.min(...clear)).toBeLessThan(0x80);
      // The one without it is drawn again after.
      expect(picture.equals(pictureOf(side))).toBeTruthy();
    }
  );
});
