import * as d3 from "d3";
import { natureColorScale } from "../constants.js";
import { safeNum, normalizeNature, setSvgLayerState } from "../utils.js";

export function CircleNetworkChart({ linksLayer }) {
  let width = 0;
  let height = 0;
  const herbBoxByKey = new Map();
  const teaByKey = new Map();
  let teaNodes = [];

  let activeTeaKey = null;
  let activeAnchor = null;
  let activeHerbData = null;
  let activeHerbTeaAnchors = null;
  let lastHerbCenters = null;

  function computeFlavorNetworkLayout(leaves, teas, cabinetChart, carouselBottomY) {
    herbBoxByKey.clear();
    teaByKey.clear();

    const list = leaves || [];
    if (!list.length) {
      teaNodes = [];
      return;
    }

    const rawBoxes = list.map((leaf) => {
      const key = leaf.data.englat;
      const cb = cabinetChart?.getHerbBox?.(key);
      const side = safeNum(cb?.side, safeNum(leaf.cabSide, 14));
      const x0 = safeNum(cb?.x0, safeNum(leaf.cabX0, 0));
      const y0 = safeNum(cb?.y0, safeNum(leaf.cabY0, 0));
      return { key, x0, y0, side };
    });

    const minX = d3.min(rawBoxes, (b) => b.x0) ?? 0;
    const maxX = d3.max(rawBoxes, (b) => b.x0 + b.side) ?? width;
    const minY = d3.min(rawBoxes, (b) => b.y0) ?? 0;
    const maxY = d3.max(rawBoxes, (b) => b.y0 + b.side) ?? height;

    const srcW = Math.max(1, maxX - minX);
    const srcH = Math.max(1, maxY - minY);
    const origCx = (minX + maxX) * 0.5;
    const origCy = (minY + maxY) * 0.5;

    const topClearY = carouselBottomY + 22;
    const availH = Math.max(200, height - topClearY - 12);
    const availW = Math.max(260, width - 36);

    const scale = Math.min(1, availW / srcW, availH / srcH);
    const targetCx = width * 0.5;
    const targetCy = topClearY + availH * 0.5;

    rawBoxes.forEach((b) => {
      const side = b.side * scale;
      const cx = targetCx + (b.x0 + b.side * 0.5 - origCx) * scale;
      const cy = targetCy + (b.y0 + b.side * 0.5 - origCy) * scale;
      herbBoxByKey.set(b.key, { x0: cx - side * 0.5, y0: cy - side * 0.5, cx, cy, side });
    });

    teaNodes = [...(teas || [])]
      .sort((a, b) => d3.ascending(a.name, b.name))
      .map((tea, idx) => {
        const node = {
          key: tea.name,
          teaData: tea,
          x: width * (0.24 + (idx % 3) * 0.26),
          y: carouselBottomY - 10,
          r: 14,
        };
        teaByKey.set(tea.name, node);
        return node;
      });
  }

  function resolveHerbCenter(englat, fallbackX, fallbackY) {
    const cur = lastHerbCenters?.get(englat) || herbBoxByKey.get(englat);
    if (!cur) return null;
    return {
      x: safeNum(cur.cx ?? cur.x0 + cur.side * 0.5, fallbackX),
      y: safeNum(cur.cy ?? cur.y0 + cur.side * 0.5, fallbackY),
    };
  }

  function renderConnectionPaths() {
    if (!linksLayer) return;
    let activeLinks = [];

    if (activeTeaKey && activeAnchor) {
      const formula = teaByKey.get(activeTeaKey)?.teaData?.formula || [];
      const sx = safeNum(activeAnchor.x, width * 0.5);
      const sy = safeNum(activeAnchor.y, 120);

      activeLinks = formula
        .map((item) => {
          const target = resolveHerbCenter(item.englat, sx, sy);
          return (
            target && {
              id: `tea:${activeTeaKey}|${item.englat}`,
              nature: normalizeNature(item.nature),
              sx,
              sy,
              tx: target.x,
              ty: target.y,
            }
          );
        })
        .filter(Boolean);
    } else if (activeHerbData && activeHerbTeaAnchors?.length) {
      const key = activeHerbData.englat;
      const target = resolveHerbCenter(key, width * 0.5, height * 0.5);
      if (target) {
        const nature = normalizeNature(activeHerbData.nature);
        activeLinks = activeHerbTeaAnchors.map((anc) => ({
          id: `herb:${key}|${anc.teaName}`,
          nature,
          sx: safeNum(anc.x, width * 0.5),
          sy: safeNum(anc.y, 120),
          tx: target.x,
          ty: target.y,
        }));
      }
    }

    if (!activeLinks.length) {
      linksLayer.selectAll("path.tea-herb-link").remove();
      return;
    }

    linksLayer
      .selectAll("path.tea-herb-link")
      .data(activeLinks, (d) => d.id)
      .join("path")
      .attr("class", "tea-herb-link is-active")
      .attr("stroke", (d) => natureColorScale(d.nature))
      .attr("d", (d) => {
        const dy = Math.max(24, (d.ty - d.sy) * 0.45);
        return `M ${d.sx},${d.sy} C ${d.sx},${d.sy + dy} ${d.tx},${d.ty - dy} ${d.tx},${d.ty}`;
      });
  }

  function clearHighlight() {
    activeTeaKey = null;
    activeAnchor = null;
    activeHerbData = null;
    activeHerbTeaAnchors = null;
    linksLayer?.selectAll("path.tea-herb-link").remove();
  }

  function build(leaves, teas, stageWidth, stageHeight, carouselBottomY = 140, cabinetChart = null) {
    width = Math.max(320, safeNum(stageWidth, 960));
    height = Math.max(280, safeNum(stageHeight, 560));
    linksLayer?.selectAll("*").remove();
    computeFlavorNetworkLayout(leaves, teas, cabinetChart, carouselBottomY);
  }

  return {
    get width() {
      return width;
    },
    get height() {
      return height;
    },
    get teaNodes() {
      return teaNodes;
    },
    build,
    getHerbBox(englat) {
      const b = herbBoxByKey.get(englat);
      return b ? { x0: b.x0, y0: b.y0, side: b.side } : null;
    },
    setVisibility(linksOpacity, interactive) {
      const op = setSvgLayerState(linksLayer, linksOpacity, false);
      if (!interactive && op <= 0.05) clearHighlight();
    },
    syncPositions(curHerbCenters) {
      lastHerbCenters = curHerbCenters;
      if ((activeTeaKey && activeAnchor) || (activeHerbData && activeHerbTeaAnchors?.length)) {
        renderConnectionPaths();
      }
    },
    highlightTeaFromCarousel(teaName, anchorPt) {
      const teaNode = teaByKey.get(teaName);
      if (!teaNode) return;
      activeHerbData = null;
      activeHerbTeaAnchors = null;
      activeTeaKey = teaName;
      activeAnchor = anchorPt || { x: teaNode.x, y: teaNode.y };
      renderConnectionPaths();
    },
    highlightByHerb(herbData, teaAnchors = []) {
      activeTeaKey = null;
      activeAnchor = null;
      activeHerbData = herbData;
      activeHerbTeaAnchors = teaAnchors;
      renderConnectionPaths();
    },
    clearHighlight,
    destroy: clearHighlight,
  };
}