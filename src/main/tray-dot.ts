// A dot in the corner of the tray's picture, while a server's page has the
// camera on (src/main/index.ts). The company's own picture is under it, so it is
// drawn here instead of kept beside it; the words are in the tray's tip and menu.

// Blue, green and red, as the picture has them.
const DOT = [0x2b, 0x32, 0xc4] as const;
// Of the picture's side.
const RADIUS = 0.28;
const GAP = 0.08;

// How much of a pixel is inside, from its distance to the edge.
const inside = (distance: number): number =>
  Math.min(1, Math.max(0, 0.5 - distance));

// `dots`: blue, green, red and alpha of each pixel, the first three already
// multiplied by the last. A clear ring parts the dot from what is under it.
export function withDot(dots: Uint8Array, side: number): Buffer {
  const drawn = Buffer.from(dots);
  const radius = side * RADIUS;
  const middle = side - radius;
  for (let y = 0; y < side; y += 1) {
    for (let x = 0; x < side; x += 1) {
      const from = Math.hypot(x + 0.5 - middle, y + 0.5 - middle);
      const dot = inside(from - radius);
      const kept = 1 - inside(from - radius - side * GAP);
      const at = (y * side + x) * 4;
      for (const [i, colour] of [...DOT, 0xff].entries()) {
        drawn[at + i] = Math.round((drawn[at + i] ?? 0) * kept + colour * dot);
      }
    }
  }
  return drawn;
}
