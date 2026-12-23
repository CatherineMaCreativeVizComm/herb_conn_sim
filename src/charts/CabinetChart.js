import * as d3 from "d3";
import { NATURE_ORDER } from "../constants.js";
import { safeNum, getGridSpan } from "../utils.js";

function packCabinetGrid(children, boxX, boxY, availW, availH, minVal, maxVal, gap = 2.4) {
  if (!children?.length) return;

  const maxSpan = maxVal === minVal ? 1 : 4;
  const spans = children.map((c) => getGridSpan(c.value, minVal, maxVal, maxSpan));
  const totalCells = d3.sum(spans, (k) => k * k);
  const targetRatio = availH / Math.max(1, availW);

  const minCols = availW < 460 ? Math.max(maxSpan * 2, 10) : Math.max(maxSpan * 3, 14);
  const maxCols = availW < 460 ? 20 : 30;

  const packForCols = (cols) => {
    const grid = [];
    const ensureRow = (r) => {
      while (grid.length <= r) grid.push(new Uint8Array(cols));
    };

    const canFit = (r, c, k) => {
      if (c + k > cols) return false;
      for (let dr = 0; dr < k; dr++) {
        ensureRow(r + dr);
        for (let dc = 0; dc < k; dc++) {
          if (grid[r + dr][c + dc]) return false;
        }
      }
      return true;
    };

    const placements = new Array(children.length);
    let maxRow = 0;

    for (let i = 0; i < children.length; i++) {
      const k = spans[i];
      let placed = false;
      for (let r = 0; !placed; r++) {
        ensureRow(r);
        for (let c = 0; c <= cols - k; c++) {
          if (canFit(r, c, k)) {
            for (let dr = 0; dr < k; dr++) grid[r + dr].fill(1, c, c + k);
            placements[i] = { r, c, k };
            maxRow = Math.max(maxRow, r + k);
            placed = true;
            break;
          }
        }
      }
    }

    const wastedCells = cols * maxRow - totalCells;
    const aspectPenalty = Math.abs(maxRow / cols - targetRatio) * cols * 0.4;
    return { cols, maxRow, placements, score: wastedCells + aspectPenalty };
  };

  let best = null;
  for (let cols = minCols; cols <= maxCols; cols++) {
    const candidate = packForCols(cols);
    if (!best || candidate.score < best.score) best = candidate;
  }

  const { cols, maxRow, placements } = best;
  const cellByW = (availW + gap) / cols;
  const cellByH = maxRow > 0 ? (availH + gap) / maxRow : cellByW;
  const cell = Math.min(cellByW, cellByH);
  const effectiveGap = Math.min(gap, cell * 0.24);

  const packedWidth = Math.max(0, cols * cell - effectiveGap);
  const packedHeight = Math.max(0, maxRow * cell - effectiveGap);

  // Center the square block strictly inside the cabinet's inner drawer cavity
  const offsetX = boxX + (availW - packedWidth) * 0.5;
  const offsetY = boxY + (availH - packedHeight) * 0.5;

  children.forEach((child, i) => {
    const { r, c, k } = placements[i];
    const side = Math.max(4, k * cell - effectiveGap);
    child.cabX0 = child.x0 = offsetX + c * cell;
    child.cabY0 = child.y0 = offsetY + r * cell;
    child.x1 = child.x0 + side;
    child.y1 = child.y0 + side;
    child.cabSide = side;
    child.cabSpan = k;
  });

  return {
    cell,
    gap: effectiveGap,
    cabinetBounds: { x: offsetX, y: offsetY, width: packedWidth, height: packedHeight },
  };
}

export function CabinetChart() {
  let width = 0;
  let height = 0;
  let cell = 14;
  let gap = 2.4;
  let boxByKey = new Map();
  let cabinetBounds = { x: 0, y: 0, width: 0, height: 0 };
  let backdropBox = { x: 0, y: 0, width: 0, height: 0 };

  function build(herbs, stageWidth, stageHeight, minVal, maxVal) {
    width = Math.max(320, safeNum(stageWidth, 960));
    height = Math.max(280, safeNum(stageHeight, 560));

    // Fixed 3:2 aspect ratio for tradi_cab_bk.png
    const safeAspect = 3 / 2;
    let bkW = width;
    let bkH = bkW / safeAspect;
    if (bkH > height) {
      bkH = height;
      bkW = bkH * safeAspect;
    }
    const bkX = (width - bkW) * 0.5;
    const bkY = (height - bkH) * 0.5;
    backdropBox = { x: bkX, y: bkY, width: bkW, height: bkH };

    // Proportional frame insets so the square grid is always smaller than the cabinet image
    // and sits cleanly inside the wooden cabinet border, top cornice, and bottom stand/legs
    const insetX = bkW * 0.105;
    const insetTop = bkH * 0.115;
    const insetBottom = bkH * 0.175;

    const innerX = bkX + insetX;
    const innerY = bkY + insetTop;
    const innerW = Math.max(120, bkW - insetX * 2);
    const innerH = Math.max(100, bkH - insetTop - insetBottom);

    const root = d3
      .hierarchy({ name: "baizigui", children: herbs })
      .sum((d) => d.count)
      .sort((a, b) => {
        const spanDiff = getGridSpan(b.value, minVal, maxVal) - getGridSpan(a.value, minVal, maxVal);
        if (spanDiff !== 0) return spanDiff;
        const na = NATURE_ORDER.get(a.data.nature) ?? 99;
        const nb = NATURE_ORDER.get(b.data.nature) ?? 99;
        return na - nb || b.value - a.value || d3.ascending(a.data.englat, b.data.englat);
      });

    const packed = packCabinetGrid(
      root.children,
      innerX,
      innerY,
      innerW,
      innerH,
      minVal,
      maxVal,
      2.4
    );

    cell = packed?.cell || 14;
    gap = packed?.gap ?? 2.4;
    cabinetBounds = packed?.cabinetBounds || { x: innerX, y: innerY, width: innerW, height: innerH };

    const leaves = root.leaves();
    boxByKey = new Map(
      leaves.map((leaf) => [
        leaf.data.englat,
        { x0: leaf.cabX0, y0: leaf.cabY0, side: leaf.cabSide },
      ])
    );

    return leaves;
  }

  return {
    get width() {
      return width;
    },
    get height() {
      return height;
    },
    get cell() {
      return cell;
    },
    get gap() {
      return gap;
    },
    build,
    getHerbBox: (englat) => boxByKey.get(englat) || { x0: 0, y0: 0, side: 14 },
    getCabinetBounds: () => cabinetBounds,
    getBackdropBox: () => backdropBox,
  };
}