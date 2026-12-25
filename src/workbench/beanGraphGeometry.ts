/**
 * Pure geometry helpers for the interactive Spring Bean Dependency Graph.
 * Guarantees monotonic, non-reversing SVG edge paths for arbitrary node drag positions,
 * handles overlapping boxes, self-loops, parallel/bidirectional lane offsets, and
 * bounding-box computation for Fit-to-View.
 */

export interface NodeBoxPos {
  x: number;
  y: number;
}

export interface EdgePairRef {
  from: string;
  to: string;
}

export interface GraphBounds {
  minX: number;
  minY: number;
  width: number;
  height: number;
}

const HORIZONTAL_CLEARANCE_THRESHOLD = 24;
const VERTICAL_CLEARANCE_THRESHOLD = 12;

/**
 * Assigns symmetric perpendicular lane offsets for multiple edges sharing the same
 * unordered node pair (e.g. bidirectional cycles `A -> B` and `B -> A`, or parallel
 * DI + messaging/thread edges between the same two beans).
 */
export function assignParallelEdgeOffsets(edges: EdgePairRef[], spacing = 14): number[] {
  const groups = new Map<string, number[]>();
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    const key = e.from <= e.to ? `${e.from}\0${e.to}` : `${e.to}\0${e.from}`;
    const list = groups.get(key);
    if (list) list.push(i);
    else groups.set(key, [i]);
  }

  const offsets = new Array<number>(edges.length).fill(0);
  for (const indices of groups.values()) {
    if (indices.length <= 1) continue;
    const mid = (indices.length - 1) / 2;
    for (let k = 0; k < indices.length; k++) {
      offsets[indices[k]] = (k - mid) * spacing;
    }
  }
  return offsets;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function roundCoord(v: number): number {
  return Math.round(v * 100) / 100;
}

/**
 * Computes an SVG path string connecting `from` to `to` (both `nodeW × nodeH` rectangles).
 * Port selection uses actual edge-to-edge clearances (`hGap`, `vGap`) rather than center
 * angle alone so wide rectangular cards never flip into inverted backwards loops when dragged.
 */
export function computeBeanEdgePath(
  from: NodeBoxPos,
  to: NodeBoxPos,
  nodeW: number,
  nodeH: number,
  laneOffset = 0
): string {
  const fx = from.x + nodeW / 2;
  const fy = from.y + nodeH / 2;
  const tx = to.x + nodeW / 2;
  const ty = to.y + nodeH / 2;
  const dx = tx - fx;
  const dy = ty - fy;

  // 1. Self-loop (same position / same node)
  if (Math.hypot(dx, dy) < 1) {
    const sx = roundCoord(from.x + nodeW * 0.72);
    const sy = roundCoord(from.y);
    const ex = roundCoord(from.x + nodeW);
    const ey = roundCoord(from.y + nodeH * 0.42);
    const c1x = roundCoord(sx + 18);
    const c1y = roundCoord(sy - 46);
    const c2x = roundCoord(ex + 46);
    const c2y = roundCoord(ey - 18);
    return `M ${sx} ${sy} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${ex} ${ey}`;
  }

  const hGap = Math.abs(dx) - nodeW;
  const vGap = Math.abs(dy) - nodeH;

  // 2. Clean horizontal clearance (or positive horizontal gap when vertical overlaps)
  const useHorizontal =
    hGap >= HORIZONTAL_CLEARANCE_THRESHOLD ||
    (hGap > 0 && vGap < VERTICAL_CLEARANCE_THRESHOLD && hGap >= vGap);

  if (useHorizontal) {
    const goRight = dx >= 0;
    const maxYOffset = Math.max(0, nodeH * 0.34);
    const yOff = clamp(laneOffset, -maxYOffset, maxYOffset);
    const x1 = roundCoord(goRight ? from.x + nodeW : from.x);
    const y1 = roundCoord(fy + yOff);
    const x2 = roundCoord(goRight ? to.x : to.x + nodeW);
    const y2 = roundCoord(ty + yOff);
    // Keep control handle <= half the horizontal gap so the curve never reverses or loops back
    const ctrl = Math.min(140, Math.max(2, hGap * 0.48));
    const cx1 = roundCoord(goRight ? x1 + ctrl : x1 - ctrl);
    const cx2 = roundCoord(goRight ? x2 - ctrl : x2 + ctrl);
    return `M ${x1} ${y1} C ${cx1} ${y1}, ${cx2} ${y2}, ${x2} ${y2}`;
  }

  // 3. Clean vertical clearance
  if (vGap > 0) {
    const goDown = dy >= 0;
    const maxXOffset = Math.max(0, nodeW * 0.36);
    const xOff = clamp(laneOffset, -maxXOffset, maxXOffset);
    const x1 = roundCoord(fx + xOff);
    const y1 = roundCoord(goDown ? from.y + nodeH : from.y);
    const x2 = roundCoord(tx + xOff);
    const y2 = roundCoord(goDown ? to.y : to.y + nodeH);
    const ctrl = Math.min(140, Math.max(2, vGap * 0.48));
    const cy1 = roundCoord(goDown ? y1 + ctrl : y1 - ctrl);
    const cy2 = roundCoord(goDown ? y2 - ctrl : y2 + ctrl);
    return `M ${x1} ${y1} C ${x1} ${cy1}, ${x2} ${cy2}, ${x2} ${y2}`;
  }

  // 4. Overlapping boxes (hGap <= 0 && vGap <= 0): connect directly along the center vector
  // without shooting out the far sides of either box.
  const dist = Math.hypot(dx, dy);
  const ux = dx / dist;
  const uy = dy / dist;
  // Canonical normal sign so opposite-direction edges (A->B vs B->A) offset to opposite sides
  const normalSign = dx > 0 || (dx === 0 && dy >= 0) ? 1 : -1;
  const px = -uy * normalSign;
  const py = ux * normalSign;
  const x1 = roundCoord(fx + px * laneOffset * 0.5);
  const y1 = roundCoord(fy + py * laneOffset * 0.5);
  const x2 = roundCoord(tx + px * laneOffset * 0.5);
  const y2 = roundCoord(ty + py * laneOffset * 0.5);
  if (Math.abs(laneOffset) > 0.5) {
    const mx = roundCoord((x1 + x2) / 2 + px * laneOffset);
    const my = roundCoord((y1 + y2) / 2 + py * laneOffset);
    return `M ${x1} ${y1} Q ${mx} ${my}, ${x2} ${y2}`;
  }
  return `M ${x1} ${y1} L ${x2} ${y2}`;
}

/**
 * Computes the actual bounding box of all positioned graph nodes (including dragged custom positions).
 */
export function computeGraphBounds(
  positions: Iterable<NodeBoxPos>,
  nodeW: number,
  nodeH: number,
  pad = 28
): GraphBounds {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const p of positions) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x + nodeW > maxX) maxX = p.x + nodeW;
    if (p.y + nodeH > maxY) maxY = p.y + nodeH;
  }

  if (!Number.isFinite(minX)) {
    return { minX: 0, minY: 0, width: 600, height: 380 };
  }

  return {
    minX: minX - pad,
    minY: minY - pad,
    width: Math.max(300, maxX - minX + pad * 2),
    height: Math.max(220, maxY - minY + pad * 2),
  };
}
