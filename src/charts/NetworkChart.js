import * as d3 from "d3";
import {
  NATURE_CONFIG,
  NATURE_ORDER,
  MIN_NATURE_SCORE,
  MAX_NATURE_SCORE,
  natureColorScale,
  GOLDEN_ANGLE,
} from "../constants.js";
import {
  clamp,
  safeNum,
  setSvgLayerState,
  createSimController,
  normalizeNature,
  computeNatureScore,
} from "../utils.js";

// Larger node radius for clear Voronoi cells + space for tea name labels
const BASE_NODE_RADIUS = 23;
const CIRCLE_SIDES = 32;

/**
 * Clips a convex polygon against the half-plane: (x - mx)*nx + (y - my)*ny <= 0
 * (Sutherland–Hodgman polygon clipping)
 */
function clipPolygonHalfPlane(poly, mx, my, nx, ny) {
  const n = poly.length;
  if (!n) return poly;
  const out = [];

  for (let i = 0; i < n; i++) {
    const cur = poly[i];
    const prev = poly[(i + n - 1) % n];
    const curDist = (cur[0] - mx) * nx + (cur[1] - my) * ny;
    const prevDist = (prev[0] - mx) * nx + (prev[1] - my) * ny;
    const curIn = curDist <= 1e-7;
    const prevIn = prevDist <= 1e-7;

    if (curIn !== prevIn) {
      const denom = prevDist - curDist;
      const t = Math.abs(denom) > 1e-9 ? prevDist / denom : 0.5;
      out.push([
        prev[0] + (cur[0] - prev[0]) * t,
        prev[1] + (cur[1] - prev[1]) * t,
      ]);
    }
    if (curIn) out.push(cur);
  }

  return out;
}

function makeCirclePolygon(radius, sides = CIRCLE_SIDES) {
  return Array.from({ length: sides }, (_, i) => {
    const a = (i / sides) * Math.PI * 2;
    return [Math.cos(a) * radius, Math.sin(a) * radius];
  });
}

function polygonToPath(poly) {
  if (!poly || poly.length < 3) return "";
  let d = `M${poly[0][0].toFixed(2)},${poly[0][1].toFixed(2)}`;
  for (let i = 1; i < poly.length; i++) {
    d += `L${poly[i][0].toFixed(2)},${poly[i][1].toFixed(2)}`;
  }
  return `${d}Z`;
}

/**
 * Builds a circular power-diagram (weighted Voronoi) tessellation for a tea's herbs
 * so each herb cell is clipped cleanly to a circle of radius `r` and weighted by `arcProp`.
 */
function buildCircularVoronoiCells(formula, r) {
  const sorted = [...(formula || [])]
    .filter((f) => (f.arcProp ?? 0) > 0.001)
    .sort(
      (a, b) =>
        (NATURE_ORDER.get(normalizeNature(a.nature)) ?? 99) -
          (NATURE_ORDER.get(normalizeNature(b.nature)) ?? 99) ||
        (b.arcProp || 0) - (a.arcProp || 0)
    );

  const basePoly = makeCirclePolygon(r);
  if (!sorted.length) {
    return [{ englat: "default", nature: "neutral", path: polygonToPath(basePoly) }];
  }
  if (sorted.length === 1) {
    return [
      {
        englat: sorted[0].englat,
        nature: normalizeNature(sorted[0].nature),
        path: polygonToPath(basePoly),
      },
    ];
  }

  const total = d3.sum(sorted, (f) => f.arcProp) || 1;
  const count = sorted.length;

  // Place seed sites on a phyllotaxis disk; larger-share herbs sit closer to center with higher power weight
  const sites = sorted.map((f, idx) => {
    const share = (f.arcProp || 0) / total;
    const radial = count === 2 ? 0.36 : Math.sqrt((idx + 0.5) / count) * 0.66;
    const theta = count === 2 ? idx * Math.PI - Math.PI * 0.25 : idx * GOLDEN_ANGLE;
    return {
      englat: f.englat,
      nature: normalizeNature(f.nature),
      share,
      x: Math.cos(theta) * r * radial,
      y: Math.sin(theta) * r * radial,
      weight: share * r * r * 0.85,
    };
  });

  // Relax seed centers briefly via Lloyd-like repulsion so cells stay chunky & organic
  for (let step = 0; step < 8; step++) {
    for (let i = 0; i < count; i++) {
      let fx = 0;
      let fy = 0;
      for (let j = 0; j < count; j++) {
        if (i === j) continue;
        const dx = sites[i].x - sites[j].x;
        const dy = sites[i].y - sites[j].y;
        const d2 = dx * dx + dy * dy + 1;
        const minSep = r * 0.42;
        if (d2 < minSep * minSep) {
          const push = (minSep - Math.sqrt(d2)) * 0.18;
          const inv = 1 / Math.sqrt(d2);
          fx += dx * inv * push;
          fy += dy * inv * push;
        }
      }
      sites[i].x += fx;
      sites[i].y += fy;
      const dist = Math.hypot(sites[i].x, sites[i].y);
      const maxDist = r * 0.72;
      if (dist > maxDist) {
        sites[i].x = (sites[i].x / dist) * maxDist;
        sites[i].y = (sites[i].y / dist) * maxDist;
      }
    }
  }

  // Clip circle against weighted bisectors (Laguerre / Power Diagram)
  const cells = [];
  for (let i = 0; i < count; i++) {
    let poly = basePoly;
    const si = sites[i];

    for (let j = 0; j < count && poly.length >= 3; j++) {
      if (i === j) continue;
      const sj = sites[j];
      const dx = sj.x - si.x;
      const dy = sj.y - si.y;
      const d2 = dx * dx + dy * dy;
      if (d2 < 1e-6) continue;

      // Power diagram shift along the line from si -> sj proportional to (wi - wj)
      const shift = clamp(0.5 + (si.weight - sj.weight) / (2 * d2), 0.14, 0.86);
      const mx = si.x + dx * shift;
      const my = si.y + dy * shift;
      const invD = 1 / Math.sqrt(d2);
      poly = clipPolygonHalfPlane(poly, mx, my, dx * invD, dy * invD);
    }

    if (poly.length >= 3) {
      cells.push({
        englat: si.englat,
        nature: si.nature,
        path: polygonToPath(poly),
      });
    }
  }

  return cells;
}

export function NetworkChart({ beeswarmLayer, onTick, onTeaHover, onTeaLeave }) {
  const simCtrl = createSimController();
  const axisGroup = beeswarmLayer.append("g").attr("class", "beeswarm-axis-group");
  const guideGroup = beeswarmLayer.append("g").attr("class", "beeswarm-hover-guide");
  const voronoiNodesGroup = beeswarmLayer.append("g").attr("class", "beeswarm-donuts-group");

  let width = 0;
  let height = 0;
  let axisY = 0;
  let centerY = 0;
  let xScale = null;

  let teaNodes = [];
  let teaNodeByKey = new Map();
  const herbTargetByKey = new Map();

  function clearHighlight() {
    voronoiNodesGroup
      .selectAll("g.beeswarm-tea-node")
      .classed("is-dimmed", false)
      .classed("is-active", false);
    guideGroup.selectAll("*").remove();
  }

  function initSimulation(teas, leaves) {
    // Scale radius comfortably to fit all teas + labels inside the stage
    const areaScale = Math.sqrt((width * height) / (1280 * 680));
    const sizeScale = clamp(areaScale, 0.68, 1.18);
    const outerR = Math.round(BASE_NODE_RADIUS * sizeScale * 10) / 10;

    teaNodes = teas.map((tea, idx) => {
      const natureScore = computeNatureScore(tea);
      const targetX = xScale(natureScore);
      return {
        key: tea.name,
        teaData: tea,
        natureScore,
        r: outerR,
        // Extra collision buffer so nearby tea names have breathing room
        collideR: outerR + Math.max(8, 11 * sizeScale),
        voronoiCells: buildCircularVoronoiCells(tea.formula, outerR),
        targetX,
        x: targetX,
        y: centerY + ((idx % 7) - 3) * (outerR * 0.65),
        vx: 0,
        vy: 0,
      };
    });

    teaNodeByKey = new Map(teaNodes.map((t) => [t.key, t]));

    const minX = outerR + 20;
    const maxX = width - outerR - 20;
    const minY = outerR + 16;
    const maxY = axisY - outerR - 20;

    const boundsForce = () => {
      for (const n of teaNodes) {
        if (n.x < minX) n.vx += (minX - n.x) * 0.5;
        else if (n.x > maxX) n.vx -= (n.x - maxX) * 0.5;
        if (n.y < minY) n.vy += (minY - n.y) * 0.5;
        else if (n.y > maxY) n.vy -= (n.y - maxY) * 0.5;
        n.x = clamp(n.x, minX, maxX);
        n.y = clamp(n.y, minY, maxY);
      }
    };

    const sim = simCtrl.attach(
      d3
        .forceSimulation(teaNodes)
        .velocityDecay(0.6)
        .alphaDecay(0.02)
        .force("x", d3.forceX((d) => d.targetX).strength(0.86))
        .force("y", d3.forceY(centerY).strength(0.065))
        .force("collide", d3.forceCollide((d) => d.collideR).strength(0.96).iterations(4))
        .force("bounds", boundsForce)
        .stop()
    );

    for (let i = 0; i < 280; i++) sim.tick();

    herbTargetByKey.clear();
    leaves.forEach((leaf) => {
      const connected = (leaf.data?.teas || [])
        .map((tName) => teaNodeByKey.get(tName))
        .filter(Boolean);
      const cx = connected.length ? d3.mean(connected, (t) => t.x) : width * 0.5;
      const cy = connected.length ? d3.mean(connected, (t) => t.y) : centerY;
      const side = Math.max(4, (leaf.cabSide || 10) * 0.45);
      herbTargetByKey.set(leaf.data?.englat, { x0: cx - side * 0.5, y0: cy - side * 0.5, side });
    });

    sim.on("tick", () => onTick?.());
  }

  function renderAxis(plotLeft, plotRight) {
    axisGroup.selectAll("*").remove();

    axisGroup
      .append("line")
      .attr("class", "beeswarm-center-guide")
      .attr("x1", plotLeft)
      .attr("x2", plotRight)
      .attr("y1", centerY)
      .attr("y2", centerY);

    const zeroX = xScale(0);
    axisGroup
      .append("line")
      .attr("class", "beeswarm-zero-line")
      .attr("x1", zeroX)
      .attr("x2", zeroX)
      .attr("y1", 16)
      .attr("y2", axisY);

    axisGroup
      .append("line")
      .attr("class", "beeswarm-axis-line")
      .attr("x1", plotLeft)
      .attr("x2", plotRight)
      .attr("y1", axisY)
      .attr("y2", axisY);

    const ticks = axisGroup
      .selectAll("g.beeswarm-tick")
      .data(NATURE_CONFIG, (d) => d.score)
      .join("g")
      .attr("class", "beeswarm-tick")
      .attr("transform", (d) => `translate(${xScale(d.score)}, ${axisY})`);

    ticks.append("line").attr("class", "beeswarm-tick-mark").attr("y1", -4).attr("y2", 5);
    ticks
      .append("text")
      .attr("class", "beeswarm-tick-num")
      .attr("y", 17)
      .text((d) => (d.score > 0 ? `+${d.score}` : String(d.score)));

    ticks
      .filter(
        (d) =>
          d.score === MIN_NATURE_SCORE ||
          d.score === -2 ||
          d.score === 0 ||
          d.score === MAX_NATURE_SCORE
      )
      .append("text")
      .attr("class", "beeswarm-tick-sub")
      .attr("y", 31)
      .text((d) => d.short);
  }

  function renderVoronoiNodes() {
    const nodeGroups = voronoiNodesGroup
      .selectAll("g.beeswarm-tea-node")
      .data(teaNodes, (d) => d.key)
      .join((enter) => {
        const g = enter.append("g").attr("class", "beeswarm-tea-node");
        g.append("circle").attr("class", "tea-circle-bg");
        g.append("g").attr("class", "tea-voronoi-group");
        g.append("circle").attr("class", "tea-voronoi-outline");
        g.append("text").attr("class", "beeswarm-tea-label");
        return g;
      });

    nodeGroups.each(function (d) {
      const g = d3.select(this).attr("transform", `translate(${d.x}, ${d.y})`);

      g.select(".tea-circle-bg").attr("r", d.r);
      g.select(".tea-voronoi-outline").attr("r", d.r);

      g.select(".tea-voronoi-group")
        .selectAll("path.tea-voronoi-cell")
        .data(d.voronoiCells, (cell, idx) => `${cell.englat}-${idx}`)
        .join("path")
        .attr("class", "tea-voronoi-cell")
        .attr("fill", (cell) => natureColorScale(cell.nature))
        .attr("d", (cell) => cell.path);

      g.select(".beeswarm-tea-label")
        .attr("x", 0)
        .attr("y", d.r + 4)
        .text(d.key);
    });

    nodeGroups
      .on("mouseenter", function (event, d) {
        onTeaHover?.(this, d, event);
      })
      .on("mouseleave", () => onTeaLeave?.());
  }

  function build(leaves, teas, stageWidth, stageHeight) {
    simCtrl.destroy();

    width = Math.max(320, safeNum(stageWidth, 960));
    height = Math.max(280, safeNum(stageHeight, 560));

    const plotPad = clamp(width * 0.06, 38, 88);
    const plotLeft = plotPad;
    const plotRight = width - plotPad;
    centerY = height * 0.45;
    axisY = height - 42;

    xScale = d3
      .scaleLinear()
      .domain([MIN_NATURE_SCORE, MAX_NATURE_SCORE])
      .range([plotLeft, plotRight]);

    initSimulation(teas || [], leaves || []);
    renderAxis(plotLeft, plotRight);
    renderVoronoiNodes();
  }

  return {
    ...simCtrl,
    get width() {
      return width;
    },
    get height() {
      return height;
    },
    build,
    getHerbBox: (englat) => herbTargetByKey.get(englat) || null,
    getTeaPos(teaName) {
      const n = teaNodeByKey.get(teaName);
      return n ? { x: safeNum(n.x, width * 0.5), y: safeNum(n.y, centerY), r: n.r } : null;
    },
    getTeaScore: (teaName) => teaNodeByKey.get(teaName)?.natureScore ?? null,
    setVisibility(opacity, interactive) {
      const op = setSvgLayerState(beeswarmLayer, opacity, interactive);
      if (!interactive || op < 0.2) clearHighlight();
    },
    syncPositions(curTeaCenters) {
      const fallbackX = safeNum(width * 0.5, 0);
      const fallbackY = safeNum(centerY, 0);
      voronoiNodesGroup.selectAll("g.beeswarm-tea-node").attr("transform", (d) => {
        const tc = curTeaCenters?.get(d.key);
        return `translate(${safeNum(tc?.x, safeNum(d.x, fallbackX))}, ${safeNum(tc?.y, safeNum(d.y, fallbackY))})`;
      });
    },
    highlightByTea(teaNode) {
      const target = teaNodeByKey.get(teaNode.key) || teaNode;
      voronoiNodesGroup
        .selectAll("g.beeswarm-tea-node")
        .classed("is-dimmed", (t) => t.key !== target.key)
        .classed("is-active", (t) => t.key === target.key);

      guideGroup.selectAll("*").remove();
      if (target && xScale && Number.isFinite(target.natureScore)) {
        const scoreX = xScale(target.natureScore);
        guideGroup
          .append("line")
          .attr("class", "beeswarm-drop-line")
          .attr("x1", target.x)
          .attr("y1", target.y + target.r + 16)
          .attr("x2", scoreX)
          .attr("y2", axisY);

        guideGroup
          .append("circle")
          .attr("class", "beeswarm-drop-dot")
          .attr("cx", scoreX)
          .attr("cy", axisY)
          .attr("r", 3.5);
      }
    },
    clearHighlight,
    destroy() {
      clearHighlight();
      simCtrl.destroy();
    },
  };
}