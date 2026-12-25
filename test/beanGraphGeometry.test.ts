import { describe, expect, it } from 'vitest';
import {
  assignParallelEdgeOffsets,
  computeBeanEdgePath,
  computeGraphBounds,
} from '../src/workbench/beanGraphGeometry';

const W = 228;
const H = 62;

function parseCubic(d: string): [number, number, number, number, number, number, number, number] {
  const m = d.match(
    /^M (-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?) C (-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?), (-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?), (-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)$/
  );
  if (!m) throw new Error(`Expected cubic path, got: ${d}`);
  return m.slice(1).map(Number) as [number, number, number, number, number, number, number, number];
}

describe('beanGraphGeometry', () => {
  it('routes left-to-right and right-to-left horizontal edges monotonically without backtracking', () => {
    // Default adjacent columns (96px horizontal gap)
    const dRight = computeBeanEdgePath({ x: 28, y: 28 }, { x: 352, y: 274 }, W, H);
    const [x1, y1, cx1, cy1, cx2, cy2, x2, y2] = parseCubic(dRight);
    expect(x1).toBe(28 + W);
    expect(x2).toBe(352);
    expect(y1).toBe(28 + H / 2);
    expect(y2).toBe(274 + H / 2);
    // Monotonic X: x1 < cx1 <= cx2 < x2 (never overshoots or loops back)
    expect(cx1).toBeGreaterThan(x1);
    expect(cx2).toBeLessThan(x2);
    expect(cx1).toBeLessThanOrEqual(cx2);
    expect(cy1).toBe(y1);
    expect(cy2).toBe(y2);

    // Dragged target to the LEFT of source
    const dLeft = computeBeanEdgePath({ x: 352, y: 28 }, { x: 28, y: 28 }, W, H);
    const [lx1, , lcx1, , lcx2, , lx2] = parseCubic(dLeft);
    expect(lx1).toBe(352);
    expect(lx2).toBe(28 + W);
    expect(lcx1).toBeLessThan(lx1);
    expect(lcx2).toBeGreaterThan(lx2);
    expect(lcx1).toBeGreaterThanOrEqual(lcx2);
  });

  it('uses vertical ports when dragged diagonally with horizontal overlap so edges never invert backwards', () => {
    // Source at (28, 28), target dragged below and shifted right by 120px (horizontally overlaps by 108px!)
    const dDown = computeBeanEdgePath({ x: 28, y: 28 }, { x: 148, y: 140 }, W, H);
    const [x1, y1, cx1, cy1, cx2, cy2, x2, y2] = parseCubic(dDown);
    // Must exit BOTTOM of source and enter TOP of target (never inverted right->left!)
    expect(x1).toBe(28 + W / 2);
    expect(y1).toBe(28 + H);
    expect(x2).toBe(148 + W / 2);
    expect(y2).toBe(140);
    expect(cx1).toBe(x1);
    expect(cx2).toBe(x2);
    expect(cy1).toBeGreaterThan(y1);
    expect(cy2).toBeLessThan(y2);
    expect(cy1).toBeLessThanOrEqual(cy2);

    // Target dragged ABOVE source with horizontal overlap
    const dUp = computeBeanEdgePath({ x: 28, y: 200 }, { x: 110, y: 80 }, W, H);
    const [, uy1, , ucy1, , ucy2, , uy2] = parseCubic(dUp);
    expect(uy1).toBe(200);
    expect(uy2).toBe(80 + H);
    expect(ucy1).toBeLessThan(uy1);
    expect(ucy2).toBeGreaterThan(uy2);
    expect(ucy1).toBeGreaterThanOrEqual(ucy2);
  });

  it('keeps tight gaps non-overshooting and handles overlapping nodes & self-loops cleanly', () => {
    // Tight 10px horizontal gap
    const dTight = computeBeanEdgePath({ x: 0, y: 0 }, { x: W + 10, y: 0 }, W, H);
    const [tx1, , tcx1, , tcx2, , tx2] = parseCubic(dTight);
    expect(tx1).toBe(W);
    expect(tx2).toBe(W + 10);
    expect(tcx1).toBeGreaterThan(tx1);
    expect(tcx2).toBeLessThan(tx2);
    expect(tcx1).toBeLessThanOrEqual(tcx2);

    // Overlapping rectangles: direct line segment (no giant outer loop)
    const dOverlap = computeBeanEdgePath({ x: 0, y: 0 }, { x: 50, y: 20 }, W, H);
    expect(dOverlap).toMatch(/^M \d+(?:\.\d+)? \d+(?:\.\d+)? L \d+(?:\.\d+)? \d+(?:\.\d+)?$/);

    // Self-loop
    const dSelf = computeBeanEdgePath({ x: 100, y: 100 }, { x: 100, y: 100 }, W, H);
    expect(dSelf.startsWith('M ')).toBe(true);
    expect(dSelf).toContain(' C ');
  });

  it('separates bidirectional / parallel edges and computes bounds including dragged negative positions', () => {
    const offsets = assignParallelEdgeOffsets([
      { from: 'OrderService', to: 'PaymentService' },
      { from: 'PaymentService', to: 'OrderService' },
      { from: 'OrderController', to: 'OrderService' },
    ]);
    expect(offsets[0]).not.toBe(offsets[1]);
    expect(offsets[0]).toBe(-offsets[1]);
    expect(offsets[2]).toBe(0);

    const p1 = computeBeanEdgePath({ x: 0, y: 0 }, { x: 350, y: 0 }, W, H, offsets[0]);
    const p2 = computeBeanEdgePath({ x: 350, y: 0 }, { x: 0, y: 0 }, W, H, offsets[1]);
    const [, y1a] = parseCubic(p1);
    const [, y1b] = parseCubic(p2);
    expect(y1a).not.toBe(y1b);

    const bounds = computeGraphBounds(
      [
        { x: -120, y: -40 },
        { x: 500, y: 300 },
      ],
      W,
      H,
      20
    );
    expect(bounds.minX).toBe(-140);
    expect(bounds.minY).toBe(-60);
    expect(bounds.width).toBe(500 + W - -120 + 40);
    expect(bounds.height).toBe(300 + H - -40 + 40);
  });
});
