/**
 * Placeholder "authorised signatory" signature, drawn as pen strokes so the same mark
 * appears on screen, in print and in the PDF. Replace with the real signature later.
 *
 * Coordinates are in a 160 x 50 box (y grows downwards). Each stroke starts at `start`
 * and continues through cubic Bezier segments [c1x, c1y, c2x, c2y, endX, endY].
 */
type Curve = [number, number, number, number, number, number];
interface Stroke {
  start: [number, number];
  curves: Curve[];
}

export const SIGNATURE_BOX = { width: 160, height: 50 };

export const SIGNATURE_STROKES: Stroke[] = [
  {
    // Looped capital and running letters
    start: [10, 34],
    curves: [
      [18, 8, 30, 6, 27, 26],
      [24, 44, 11, 44, 16, 33],
      [22, 22, 34, 20, 38, 30],
      [41, 38, 45, 38, 48, 26],
      [51, 17, 54, 17, 55, 30],
      [56, 39, 61, 39, 64, 24],
      [66, 15, 71, 16, 70, 28],
      [69, 41, 65, 48, 59, 45],
      [55, 42, 62, 33, 75, 30],
      [86, 27, 98, 24, 112, 19],
      [118, 17, 122, 20, 116, 25],
    ],
  },
  {
    // Underline flourish
    start: [34, 43],
    curves: [[58, 47, 96, 36, 140, 39]],
  },
];

/** SVG path data for one stroke. */
export function strokePath(s: Stroke) {
  return `M${s.start[0]} ${s.start[1]} ` + s.curves.map((c) => `C${c.join(' ')}`).join(' ');
}

/**
 * The same stroke as jsPDF `lines()` segments, each relative to the end of the previous one.
 */
export function strokeSegments(s: Stroke): Curve[] {
  let [x, y] = s.start;
  return s.curves.map(([c1x, c1y, c2x, c2y, ex, ey]) => {
    const seg: Curve = [c1x - x, c1y - y, c2x - x, c2y - y, ex - x, ey - y];
    [x, y] = [ex, ey];
    return seg;
  });
}
