import * as d3 from "d3";
import {
  FLAVOR_ORDER,
  NATURE_ORDER,
  NATURE_SCORE_BY_KEY,
  SCORE_TO_NATURE_LABEL,
  MIN_NATURE_SCORE,
  MAX_NATURE_SCORE,
  STAGE_WINDOWS,
  GOLDEN_ANGLE,
} from "./constants.js";

const ALLOWED_FLAVORS = new Set(FLAVOR_ORDER);

// --------------------------------------------------------------------------
// General Math, Viewport, URL & Grid Helpers
// --------------------------------------------------------------------------

export const clamp = (val, min, max) => Math.max(min, Math.min(max, val));
export const lerp = (a, b, t) => a + (b - a) * t;
export const safeNum = (val, fallback = 0) => (Number.isFinite(val) ? val : fallback);

export const getViewportSize = () => ({
  vw: document.documentElement.clientWidth || window.innerWidth || 1000,
  vh: window.innerHeight || 700,
});

export function getStageBounds() {
  const { vw, vh } = getViewportSize();
  return {
    vw,
    vh,
    width: Math.max(320, Math.min(vw * 0.9, 1800)),
    height: Math.max(280, vh * 0.8),
  };
}

/**
 * Larger uniform diameter for circular herb photo nodes (Intro & Free Cloud),
 * while Cabinet / Flavor / Network preserve 1x1..4x4 frequency encoding.
 */
export function computePhotoHerbSide(stageW, stageH) {
  return Math.round(clamp(Math.min(stageW, stageH) * 0.064, 30, 48));
}

export const toEnvUrl = (url) =>
  url && import.meta.env?.DEV
    ? url.replace("https://multimedia.scmp.com", "/api/multimedia")
    : url;

export function getGridSpan(val, minVal, maxVal, maxSpan = 4) {
  if (maxVal === minVal) return 1;
  const norm = (Math.sqrt(val) - Math.sqrt(minVal)) / (Math.sqrt(maxVal) - Math.sqrt(minVal));
  return clamp(Math.round(1 + norm * (maxSpan - 1)), 1, maxSpan);
}

function gcd(a, b) {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y !== 0) [x, y] = [y, x % y];
  return x || 1;
}

function reduceRatio(nums) {
  if (!nums?.length) return [];
  const divisor = nums.reduce((acc, n) => gcd(acc, n), nums[0] || 1);
  return nums.map((n) => Math.max(1, Math.round(n / divisor)));
}

export function normalizeFlavor(raw) {
  const s = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/^slight(?:ly)?\s+/i, "")
    .trim();
  if (!s) return "";
  if (s === "astringent") return "sour";
  if (s === "bland") return "sweet";
  return s;
}

export function sanitizeFlavors(flavors, fallbackEmpty = true) {
  const mapped = [];
  for (const f of flavors || []) {
    const norm = normalizeFlavor(f);
    if (norm && ALLOWED_FLAVORS.has(norm) && !mapped.includes(norm)) mapped.push(norm);
  }
  return !mapped.length && fallbackEmpty ? ["sweet"] : mapped;
}

export function normalizeNature(raw) {
  const s = String(raw || "neutral").trim().toLowerCase();
  if (!s || s === "bland" || s === "neutral") return "neutral";
  if (/^(strong|strongly|extremely)\s+cold$/.test(s)) return "strongly cold";
  if (/^(light|lightly|slightly)\s+cold$/.test(s)) return "slightly cold";
  if (/^(light|lightly|slightly)\s+cool$/.test(s) || s === "cool") return "cool";
  if (/^(light|lightly|slightly)\s+warm$/.test(s)) return "slightly warm";
  if (/^(?:(?:strong|strongly)\s+)?(?:warm|hot)$/.test(s)) return "warm";
  return NATURE_SCORE_BY_KEY.has(s) ? s : "neutral";
}

export function splitCommaList(str) {
  if (!str) return [];
  return String(str)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function resolveAssetUrl(rawPath, rootUrl, fallbackUrl) {
  const raw = String(rawPath || "").trim();
  if (!raw) return fallbackUrl;
  if (/^https?:\/\//i.test(raw)) return raw;
  const cleanFile = raw.replace(/^\/?api\/multimedia\/?/i, "").replace(/^\/+/, "");
  return `${rootUrl}${cleanFile}`;
}

export function parseFormulaValue(rawVal) {
  const raw = String(rawVal ?? "").trim();
  if (!raw || raw.includes("适量")) return { isDefault: true, num: 0, raw: raw || "适量" };
  const match = raw.match(/(\d+(?:\.\d+)?)/);
  const num = match ? parseFloat(match[1]) : NaN;
  return Number.isFinite(num) && num > 0
    ? { isDefault: false, num, raw }
    : { isDefault: true, num: 0, raw };
}

// --------------------------------------------------------------------------
// Tea & Herb Domain Calculations
// --------------------------------------------------------------------------

export function hasSweetAndBitter(flavors) {
  const list = sanitizeFlavors(flavors, false);
  return list.includes("sweet") && list.includes("bitter");
}

export function getTopUsedHerbs(herbs, limit = 20) {
  const count = Math.max(0, Math.floor(limit));
  if (!count || !herbs?.length) return new Set();
  return new Set(
    [...herbs]
      .sort((a, b) => (b.count || 0) - (a.count || 0) || d3.ascending(a.englat, b.englat))
      .slice(0, count)
      .map((h) => h.englat)
  );
}

function getFormulaWeights(formula) {
  const measuredSum = d3.sum(formula, (f) =>
    !f.isDefault && Number.isFinite(f.proportion) ? f.proportion : 0
  );
  const useMeasured = measuredSum > 0;
  return formula.map((item) => {
    if (useMeasured) return !item.isDefault && Number.isFinite(item.proportion) ? item.proportion : 0;
    if (Number.isFinite(item.arcProp)) return item.arcProp;
    return formula.length > 0 ? 1 / formula.length : 0;
  });
}

export function computeNatureScore(tea) {
  const formula = tea?.formula || [];
  if (!formula.length) return 0;

  const weights = getFormulaWeights(formula);
  let weightedSum = 0;
  let totalWeight = 0;

  formula.forEach((f, i) => {
    const w = weights[i];
    if (w <= 0) return;
    const score = NATURE_SCORE_BY_KEY.get(normalizeNature(f.nature)) ?? 0;
    weightedSum += w * score;
    totalWeight += w;
  });

  return clamp(
    totalWeight > 0 ? weightedSum / totalWeight : 0,
    MIN_NATURE_SCORE,
    MAX_NATURE_SCORE
  );
}

export function computeTeaFlavorProfile(tea, flavors = FLAVOR_ORDER, herbFlavorsMap = null) {
  const rawMap = new Map(flavors.map((f) => [f, 0]));
  const formula = tea?.formula || [];
  const weights = getFormulaWeights(formula);
  let totalWeight = 0;

  formula.forEach((item, i) => {
    const w = weights[i];
    if (w <= 0) return;
    const rawFlList = herbFlavorsMap?.get(item.englat) || item.flavors || ["sweet"];
    const validList = sanitizeFlavors(rawFlList).filter((fl) => rawMap.has(fl));
    const effectiveList = validList.length ? validList : ["sweet"];
    const perFlavorWeight = w / effectiveList.length;

    effectiveList.forEach((fl) => rawMap.set(fl, (rawMap.get(fl) || 0) + perFlavorWeight));
    totalWeight += w;
  });

  const denom = totalWeight > 0 ? totalWeight : 1;
  const shareByFlavor = new Map();
  const scores = flavors.map((flavor) => {
    const share = clamp((rawMap.get(flavor) || 0) / denom, 0, 1);
    shareByFlavor.set(flavor, share);
    return { flavor, share };
  });

  return { scores, shareByFlavor };
}

export function getHerbTeaUsagePct(herbData, totalTeas = 0) {
  const usedCount = Array.isArray(herbData?.teas)
    ? new Set(herbData.teas).size
    : herbData?.count || 0;
  const rawPct = totalTeas > 0 ? (usedCount / totalTeas) * 100 : 0;
  return rawPct > 0 && rawPct < 1 ? rawPct.toFixed(1) : String(Math.round(rawPct));
}

export function formatHerbTeaUsage(herbData, totalTeas = 0) {
  const pctStr = getHerbTeaUsagePct(herbData, totalTeas);
  return `${pctStr}% of tea use ${herbData?.englat || ""}`;
}

export function formatFormulaRatio(teaData) {
  const items = [...(teaData?.formula || [])]
    .filter((f) => (f.arcProp ?? f.proportion ?? 0) > 0.001)
    .sort(
      (a, b) =>
        (NATURE_ORDER.get(normalizeNature(a.nature)) ?? 99) -
        (NATURE_ORDER.get(normalizeNature(b.nature)) ?? 99)
    );

  if (!items.length) return "—";
  if (items.length === 1) return "1";

  const weights = items.map((f) =>
    f.arcProp > 0 ? f.arcProp : f.proportion > 0 ? f.proportion : 1
  );
  const total = d3.sum(weights) || 1;
  const norm = weights.map((w) => w / total);

  let bestCandidate = norm.map(() => 1);
  let bestErr = Infinity;

  for (let sumParts = items.length; sumParts <= 240; sumParts++) {
    const candidate = norm.map((p) => Math.max(1, Math.round(p * sumParts)));
    const candSum = d3.sum(candidate) || 1;
    const maxErr = d3.max(norm, (n, i) => Math.abs(n - candidate[i] / candSum)) || 0;
    if (maxErr < bestErr) {
      bestErr = maxErr;
      bestCandidate = candidate;
    }
    if (maxErr < 0.0035) break;
  }

  return reduceRatio(bestCandidate).join(":");
}

export function formatTeaNature(rawScore, teaData = null) {
  if (teaData?.nature) return teaData.nature;
  if (!Number.isFinite(rawScore)) return "Neutral (0.0)";
  const rounded = clamp(Math.round(rawScore), MIN_NATURE_SCORE, MAX_NATURE_SCORE);
  const label = SCORE_TO_NATURE_LABEL.get(rounded) || "Neutral";
  return `${label} (${rawScore > 0 ? "+" : ""}${rawScore.toFixed(1)})`;
}

export function formatFlavorSummary(flavorScores) {
  return (
    flavorScores
      ?.filter((s) => s.share > 0.005)
      .sort((a, b) => b.share - a.share)
      .map((s) => `${s.flavor} ${(s.share * 100).toFixed(0)}%`)
      .join(" · ") || "None"
  );
}

// --------------------------------------------------------------------------
// Shared DOM Templates, CSS Custom Properties, SVG & Simulation Helpers
// --------------------------------------------------------------------------

export function cloneTemplate(rootEl, selector) {
  const tpl = rootEl?.querySelector(selector);
  return tpl?.content?.firstElementChild?.cloneNode(true) || null;
}

export function setCssVars(node, vars) {
  if (!node) return;
  for (const [key, val] of Object.entries(vars)) {
    node.style.setProperty(key, String(val));
  }
}

export function bindImageFallback(imgNode, fallbackUrl, attr = "src") {
  if (!imgNode) return;
  imgNode.onerror = () => {
    if (imgNode.getAttribute(attr) !== fallbackUrl) imgNode.setAttribute(attr, fallbackUrl);
  };
}

export function setSvgLayerState(selection, opacity, interactive = false) {
  if (!selection) return 0;
  const op = safeNum(opacity, 0);
  const visible = op > 0.005;
  selection
    .attr("opacity", op)
    .classed("is-hidden", !visible)
    .classed("is-interactive", visible && interactive);
  return op;
}

export function syncCircleClipPaths(defs, className, idPrefix, items, getRadius, minR = 2) {
  if (!defs) return;
  defs
    .selectAll(`clipPath.${className}`)
    .data(items, (d) => d.key)
    .join("clipPath")
    .attr("class", className)
    .attr("id", (_, i) => `${idPrefix}-${i}`)
    .selectAll("circle")
    .data((d) => [d])
    .join("circle")
    .attr("cx", 0)
    .attr("cy", 0)
    .attr("r", (d) => Math.max(minR, getRadius(d)));
}

export function applyClippedImage(
  imgSel,
  href,
  fallbackUrl,
  radius,
  clipId,
  aspect = "xMidYMid meet"
) {
  imgSel
    .attr("href", href || fallbackUrl)
    .attr("x", -radius)
    .attr("y", -radius)
    .attr("width", radius * 2)
    .attr("height", radius * 2)
    .attr("preserveAspectRatio", aspect)
    .attr("clip-path", `url(#${clipId})`);
  bindImageFallback(imgSel.node(), fallbackUrl, "href");
}

export function createSimController() {
  let sim = null;
  let running = false;

  const sleep = () => {
    if (!sim) return;
    running = false;
    sim.alphaTarget(0).stop();
  };

  const destroy = () => {
    sleep();
    sim = null;
  };

  return {
    get sim() {
      return sim;
    },
    get isRunning() {
      return running;
    },
    attach(nextSim) {
      destroy();
      sim = nextSim;
      return sim;
    },
    wake(alpha = 0.14) {
      if (running || !sim) return;
      running = true;
      sim.alpha(Math.max(sim.alpha(), alpha)).restart();
    },
    sleep,
    reheat(target = 0.16) {
      if (!sim) return;
      running = true;
      sim.alphaTarget(target).restart();
    },
    coolDown: () => sim?.alphaTarget(0),
    destroy,
  };
}

export function clientToSvgPoint(svgEl, clientX, clientY) {
  if (!svgEl) return { x: clientX, y: clientY };
  const ctm = svgEl.getScreenCTM();
  if (ctm) {
    const pt = svgEl.createSVGPoint();
    pt.x = clientX;
    pt.y = clientY;
    const mapped = pt.matrixTransform(ctm.inverse());
    return { x: mapped.x, y: mapped.y };
  }
  const rect = svgEl.getBoundingClientRect();
  return { x: clientX - rect.left, y: clientY - rect.top };
}

export function computeTooltipPosition(x0, y0, boxW, stageW, stageH, ttNode, offset = 8) {
  const ttW = ttNode?.offsetWidth || 150;
  const ttH = ttNode?.offsetHeight || 110;
  let left = x0 + boxW + offset;
  if (left + ttW > stageW) left = Math.max(4, x0 - ttW - offset);
  return {
    left: clamp(left, 4, Math.max(4, stageW - ttW - 4)),
    top: clamp(y0, 4, Math.max(4, stageH - ttH - 4)),
  };
}

export function computeDrawerTooltipAnchor(x0, y0, side, stageW, ttNode) {
  const ttW = ttNode?.offsetWidth || 220;
  const ttH = ttNode?.offsetHeight || 62;
  const centerX = x0 + side * 0.5;

  // Keep the card centered on the drawer mouth, shifting only if near left/right SVG edges
  const clampedCenter = clamp(centerX, ttW * 0.5 + 6, Math.max(ttW * 0.5 + 6, stageW - ttW * 0.5 - 6));
  const deltaPx = clampedCenter - centerX;
  const shiftX = `calc(-50% + ${deltaPx.toFixed(1)}px)`;

  // Anchor to the top rim of the square; if a top-row square leaves no headroom above 0, anchor slightly lower so it stays onscreen
  const minTopY = Math.max(4, ttH - 12);
  const anchorY = Math.max(y0, minTopY);

  return { x: centerX, y: anchorY, shiftX };
}
// --------------------------------------------------------------------------
// Chart Layout Geometry (Intro Orbits & Free Cloud)
// --------------------------------------------------------------------------

export function isFullCircleIntroTea(tea) {
  const id = String(tea?.id ?? "").trim();
  const name = String(tea?.name ?? "").toLowerCase();
  const count = tea?.formula?.length || 0;
  return (
    count >= 14 ||
    name.includes("24") ||
    name.includes("twenty-four") ||
    name.includes("廿四") ||
    (id === "141" && count > 10)
  );
}

export function computeIntroOrbitLayout(nHerbs, herbSide, teaR, isFullCircle, maxRadius) {
  const count = Math.max(1, nHerbs);
  const minClearance = teaR + herbSide * 0.5 + 10;

  if (isFullCircle) {
    const neededR = (count * (herbSide + 5)) / (Math.PI * 2);
    const orbitR = clamp(Math.max(minClearance, neededR), minClearance, Math.max(minClearance, maxRadius));
    const angles = Array.from({ length: count }, (_, i) => -Math.PI * 0.5 + (i / count) * Math.PI * 2);
    return { orbitR, angles };
  }

  const sweep = (Math.PI * 5) / 6;
  const startAngle = -Math.PI * 0.5 - sweep * 0.5;
  const steps = Math.max(1, count - 1);
  const neededR = count === 1 ? minClearance : (steps * (herbSide + 8)) / sweep;
  const orbitR = clamp(Math.max(minClearance, neededR), minClearance, Math.max(minClearance, maxRadius));
  const angles =
    count === 1
      ? [-Math.PI * 0.5]
      : Array.from({ length: count }, (_, i) => startAngle + (i / steps) * sweep);

  return { orbitR, angles };
}

export function computeFreeHerbCloudBoxes(leaves, stageW, stageH, carouselBottomY, photoSide = 38) {
  const n = Math.max(1, leaves?.length || 1);
  const side = photoSide;
  const r = side * 0.5;

  const padX = 12 + r;
  const topY = carouselBottomY + 14 + r;
  const botY = Math.max(topY + 100, stageH - 12 - r);
  const availH = botY - topY;
  const centerX = stageW * 0.5;
  const centerY = topY + availH * 0.5;
  const rx = Math.max(140, stageW * 0.45);
  const ry = Math.max(60, availH * 0.46);

  const hashStr = (s) => {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    return h >>> 0;
  };

  const mingled = [...(leaves || [])].sort(
    (a, b) => hashStr(a.data?.englat || "") - hashStr(b.data?.englat || "")
  );

  const nodes = mingled.map((leaf, i) => {
    const h = hashStr(leaf.data?.englat || String(i));
    const jitterA = ((h & 0xffff) / 0xffff - 0.5) * 0.34;
    const jitterB = (((h >>> 16) & 0xffff) / 0xffff - 0.5) * 0.28;
    const baseFrac = Math.pow((i + 0.5) / n, 0.56);
    const theta = i * GOLDEN_ANGLE + jitterA;
    const contour =
      1 +
      0.16 * Math.sin(theta * 3 + 0.7) +
      0.11 * Math.cos(theta * 5 - 1.2) +
      0.07 * Math.sin(theta * 2 + 2.1);

    const radial = clamp(baseFrac * contour + jitterB * 0.22, 0.04, 1.05);
    const waveY = Math.sin(((Math.cos(theta) * radial + 1) * 0.5) * Math.PI * 2.2) * (ry * 0.14);
    const targetX = clamp(centerX + Math.cos(theta) * rx * radial, padX, stageW - padX);
    const targetY = clamp(centerY + Math.sin(theta) * ry * radial + waveY, topY, botY);

    return {
      key: leaf.data.englat,
      targetX,
      targetY,
      collideR: r + 2.5 + (h % 4) * 0.7,
      x: targetX,
      y: targetY,
    };
  });

  const sim = d3
    .forceSimulation(nodes)
    .velocityDecay(0.55)
    .force("x", d3.forceX((d) => d.targetX).strength(0.06))
    .force("y", d3.forceY((d) => d.targetY).strength(0.075))
    .force("charge", d3.forceManyBody().strength(-14).distanceMax(side * 3.2))
    .force("collide", d3.forceCollide((d) => d.collideR).strength(0.92).iterations(3))
    .stop();

  for (let t = 0; t < 160; t++) {
    sim.tick();
    for (const nd of nodes) {
      nd.x = clamp(nd.x, padX, stageW - padX);
      nd.y = clamp(nd.y, topY, botY);
    }
  }

  return new Map(nodes.map((nd) => [nd.key, { x0: nd.x - r, y0: nd.y - r, side }]));
}

// --------------------------------------------------------------------------
// 8-Stop Scroll Timeline & Morph Interpolation (0..7, No Bridge Frames)
// --------------------------------------------------------------------------

export function resolveActiveStage(p) {
  for (const win of STAGE_WINDOWS) {
    if (p >= win.min && p <= win.max) return win.name;
  }
  return null;
}

export function resolveStepHighlightSets(phase, state) {
  const herbPhaseMap = {
    f2_sweet_bitter: state.sweetBitterHerbs,
    f3_top20: state.top20Herbs,
    f3_top1: state.top1Herb,
  };
  const activeHerbSet = herbPhaseMap[phase]?.size ? herbPhaseMap[phase] : null;

  let activeTeaKey = null;
  if (phase === "f4_tea_141" || phase === "f5_tea_141") {
    activeTeaKey = state.teaNameById.get("141") || null;
  } else if (phase === "f4_tea_17") {
    activeTeaKey = state.teaNameById.get("17") || null;
  }

  const targetTea = activeTeaKey ? state.teaByName.get(activeTeaKey) : null;
  const connectedHerbSet = targetTea?.formula?.length
    ? new Set(targetTea.formula.map((f) => f.englat))
    : null;

  return { activeHerbSet, activeTeaKey, connectedHerbSet };
}

export function interpolateStageSize(p, charts) {
  const { cabinet, network, flavor, beeswarm, ridgeline } = charts;
  const stopsW = [
    cabinet.width,
    cabinet.width, // Frame 2 stays anchored to cabinet size
    flavor.width,
    cabinet.width,
    beeswarm.width,
    ridgeline.width,
  ];
  const stopsH = [
    cabinet.height,
    cabinet.height,
    flavor.height,
    cabinet.height,
    beeswarm.height,
    ridgeline.height,
  ];

  const idx = clamp(Math.floor(p), 0, 4);
  const t = clamp(p - idx, 0, 1);
  const width = lerp(stopsW[idx], stopsW[idx + 1], t);
  const height = lerp(stopsH[idx], stopsH[idx + 1], t);

  return { width, height, cabinetShiftX: (width - cabinet.width) * 0.5 };
}

export function interpolateHerbBox(p, key, charts, cabinetShiftX) {
  const rawCab = charts.cabinet.getHerbBox(key);
  const bCab = { x0: rawCab.x0 + cabinetShiftX, y0: rawCab.y0, side: rawCab.side };
  const bFlavor = charts.flavor.getHerbBox(key) || bCab;
  const bBee = charts.beeswarm.getHerbBox(key) || bFlavor;

  // 0: freq cabinet -> 1: circle network (cabinet squares stay in place) -> 2: flavor -> 3: nature cabinet -> 4..5: donut
  const boxes = [bCab, bCab, bFlavor, bFlavor, bBee, bBee];
  const seg = clamp(Math.floor(Math.min(p, 4.999)), 0, 4);
  const t = clamp(p - seg, 0, 1);
  const from = boxes[seg];
  const to = boxes[seg + 1];

  return {
    x0: lerp(from.x0, to.x0, t),
    y0: lerp(from.y0, to.y0, t),
    side: lerp(from.side, to.side, t),
    introBox: null,
    isFeaturedInIntro: false,
  };
}

export function interpolateTeaCenter(p, teaNode, charts) {
  const bPos = charts.beeswarm.getTeaPos(teaNode.key) || teaNode;
  const rPos = charts.ridgeline.getTeaPos(teaNode.key) || bPos;

  if (p <= 4) {
    const t = clamp((p - 1) / 3, 0, 1);
    return {
      x: lerp(teaNode.x, bPos.x, t),
      y: lerp(teaNode.y, bPos.y, t),
      r: lerp(teaNode.r, bPos.r, t),
    };
  }

  const t = clamp(p - 4, 0, 1);
  return {
    x: lerp(bPos.x, rPos.x, t),
    y: lerp(bPos.y, rPos.y, t),
    r: lerp(bPos.r, rPos.r, t),
  };
}