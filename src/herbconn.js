import * as d3 from "d3";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import herbconnHTML from "./herbconn.html?raw";
import herbconnCSS from "./herbconn.css?raw";

import {
  URLS,
  CABINET_UNCOLORED_FILL,
  natureColorScale,
  MAX_MORPH_P,
  PHASE_TO_BOX_ID,
} from "./constants.js";
import {
  clamp,
  toEnvUrl,
  getViewportSize,
  getStageBounds,
  setCssVars,
  bindImageFallback,
  setSvgLayerState,
  getHerbTeaUsagePct,
  formatFormulaRatio,
  formatTeaNature,
  formatFlavorSummary,
  sanitizeFlavors,
  hasSweetAndBitter,
  getTopUsedHerbs,
  resolveActiveStage,
  interpolateStageSize,
  interpolateHerbBox,
  interpolateTeaCenter,
  resolveStepHighlightSets,
  computeTooltipPosition,
  computeDrawerTooltipAnchor,
} from "./utils.js";
import { loadGraphDataset } from "./data_fetch.js";

import { TeaListChart } from "./charts/TeaListChart.js";
import { FlavorChart } from "./charts/FlavorChart.js";
import { CabinetChart } from "./charts/CabinetChart.js";
import { CircleNetworkChart } from "./charts/CircleNetworkChart.js";
import { NetworkChart } from "./charts/NetworkChart.js";
import { RidgelineChart } from "./charts/RidgelineChart.js";

gsap.registerPlugin(ScrollTrigger);

const DRAWER_STAGES = new Set(["cabinetPlain", "network", "flavor", "cabinet"]);
const TEA_LIST_STAGES = new Set(["network", "flavor", "cabinet"]);

function applyShadowStyles(shadowRoot, cssText) {
  if (typeof CSSStyleSheet !== "undefined" && "adoptedStyleSheets" in shadowRoot) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(cssText);
    shadowRoot.adoptedStyleSheets = [sheet];
    return;
  }
  const styleEl = document.createElement("style");
  styleEl.textContent = cssText;
  shadowRoot.prepend(styleEl);
}

export function createHerbConnVis(hostEl) {
  if (!hostEl) throw new Error("createHerbConnVis requires a host DOM element.");

  const shadowRoot = hostEl.shadowRoot || hostEl.attachShadow({ mode: "open" });

  let els = {};
  let charts = {};
  let data = null;
  let masterTl = null;
  let phaseProgressMap = new Map();
  let resizeTimer = null;
  let onResize = null;
  let observer = null;
  let destroyed = false;

  let hoveredCarouselTeaKey = null;
  let hoveredCarouselItemEl = null;
  let hoveredNetworkHerbKey = null;

  const INITIAL_TL_STATE = {
    _hold: 0,
    morphP: 0,
    phase: "between_cloud_cabinet",
    bgScale: 1,
    circleRatio: 0,
    herbImg: 0,
    natureReveal: 0,
    cabBk: 1,
    axes: 0,
    drawers: 1,
    teaList: 0,
    netLinks: 0,
    beeswarm: 0,
    ridgeline: 0,
    rise: 0,
  };

  const tlState = { ...INITIAL_TL_STATE };

  const state = {
    width: 0,
    height: 0,
    cabinetShiftX: 0,
    minVal: 1,
    maxVal: 1,
    top20Herbs: new Set(),
    top1Herb: new Set(),
    sweetBitterHerbs: new Set(),
    teaNameById: new Map(),
    teaByName: new Map(),
  };

  // --------------------------------------------------------------------------
  // Hover & Tooltip Delegation
  // --------------------------------------------------------------------------

  function hideTooltip() {
    els.tooltip?.classed("is-visible", false);
  }

  function hideHoverGuides() {
    hoveredCarouselTeaKey = null;
    hoveredCarouselItemEl = null;
    hoveredNetworkHerbKey = null;
    hideTooltip();
    els.networkLabelsLayer?.selectAll("*").remove();
    charts.teaList?.clearExternalHighlight();
    charts.network?.clearHighlight();
    charts.beeswarm?.clearHighlight();
    charts.ridgeline?.clearHighlight();
  }

  function showTooltip(fields, x0, y0, boxW) {
    els.tooltip?.classed("is-drawer-card", false);
    els.ttDrawerCard?.classed("is-hidden", true);
    els.ttStandardBody?.classed("is-hidden", false);

    els.ttTitle?.text(fields.title || "");
    for (const [key, rowEl, valEl] of [
      ["flavor", els.ttRowFlavor, els.ttValFlavor],
      ["nature", els.ttRowNature, els.ttValNature],
      ["usage", els.ttRowUsage, els.ttValUsage],
      ["proportion", els.ttRowProportion, els.ttValProportion],
    ]) {
      const val = fields[key];
      rowEl?.classed("is-hidden", val == null);
      if (val != null) valEl?.text(val);
    }

    const ttNode = els.tooltip?.node();
    const { left, top } = computeTooltipPosition(x0, y0, boxW, state.width, state.height, ttNode);
    setCssVars(ttNode, {
      "--tt-x": `${left}px`,
      "--tt-y": `${top}px`,
      "--tt-shift-x": "0px",
    });
    els.tooltip?.classed("is-visible", true);
  }

  function showDrawerCardTooltip(herbData, x0, y0, side) {
    const ttNode = els.tooltip?.node();
    if (!ttNode) return;

    // Fallback gracefully if HTML still uses standard tooltip markup without #ttDrawerCard
    if (!els.ttDrawerCard || els.ttDrawerCard.empty()) {
      const pctStr = getHerbTeaUsagePct(herbData, data?.teas?.length || 0);
      const cleanFlavors = sanitizeFlavors(herbData.flavors);
      showTooltip(
        {
          title: herbData.englat,
          usage: `${pctStr}% of tea use ${herbData.englat}`,
          nature: `${herbData.nature || "neutral"} nature`,
          flavor: `${cleanFlavors.length ? cleanFlavors.join(" · ") : "sweet"} flavor`,
        },
        x0,
        y0,
        side
      );
      return;
    }

    els.tooltip.classed("is-visible", false).classed("is-drawer-card", true);
    els.ttStandardBody?.classed("is-hidden", true);
    els.ttDrawerCard?.classed("is-hidden", false);

    const imgUrl = herbData.herbImg || URLS.defaultHerb;
    els.ttHerbImg?.attr("src", imgUrl).attr("alt", herbData.englat || "");
    bindImageFallback(els.ttHerbImg?.node(), URLS.defaultHerb, "src");

    const pctStr = getHerbTeaUsagePct(herbData, data?.teas?.length || 0);
    const usageNode = els.ttDrawerUsage?.node();
    if (usageNode) {
      usageNode.textContent = `${pctStr}% of tea use `;
      const strong = document.createElement("strong");
      strong.textContent = herbData.englat || "";
      usageNode.appendChild(strong);
    }

    const natureText = `${herbData.nature || "neutral"} nature`;
    const cleanFlavors = sanitizeFlavors(herbData.flavors);
    const flavorText = `${cleanFlavors.length ? cleanFlavors.join(" · ") : "sweet"} flavor`;

    els.ttDrawerNature?.text(natureText);
    els.ttDrawerFlavor?.text(flavorText);

    const { x, y, shiftX } = computeDrawerTooltipAnchor(x0, y0, side, state.width, ttNode);
    setCssVars(ttNode, {
      "--tt-x": `${x}px`,
      "--tt-y": `${y}px`,
      "--tt-shift-x": shiftX,
    });

    void ttNode.offsetWidth;
    els.tooltip.classed("is-visible", true);
  }

  function onCarouselTeaEnter(itemEl, d) {
    const stage = resolveActiveStage(tlState.morphP);
    if (!TEA_LIST_STAGES.has(stage)) return;

    hoveredNetworkHerbKey = null;
    hoveredCarouselTeaKey = d.key;
    hoveredCarouselItemEl = itemEl;
    hideTooltip();

    const anchorPt = charts.teaList.getTeaAnchorInSvg(els.svg.node(), d.key, itemEl);
    charts.network.highlightTeaFromCarousel(d.key, anchorPt);
    renderFrame();
  }

  function onCarouselTeaLeave() {
    hoveredCarouselTeaKey = null;
    hoveredCarouselItemEl = null;
    charts.network?.clearHighlight();
    renderFrame();
  }

  function onHerbEnter(nodeEl, d) {
    const stage = resolveActiveStage(tlState.morphP);
    if (!DRAWER_STAGES.has(stage)) return;
    if (TEA_LIST_STAGES.has(stage) && hoveredCarouselTeaKey) return;

    const g = d3.select(nodeEl);
    const x0 = Number(g.attr("data-cur-x0") ?? 0);
    const y0 = Number(g.attr("data-cur-y0") ?? 0);
    const side = Number(g.attr("data-cur-side") ?? 16);

    showDrawerCardTooltip(d.data, x0, y0, side);

    // Whenever the tea list is showing (Frames 2, 3, and 4), connect the hovered herb to its teas!
    if (TEA_LIST_STAGES.has(stage)) {
      hoveredNetworkHerbKey = d.data.englat;
      const connectedTeaSet = new Set(d.data.teas || []);
      charts.teaList.pauseAndHighlightTeas(connectedTeaSet);
      const teaAnchors = charts.teaList.getVisibleTeaAnchorsInSvg(els.svg.node(), connectedTeaSet);
      charts.network.highlightByHerb(d.data, teaAnchors);
      renderFrame();
    }
  }

  function onHerbLeave() {
    if (hoveredCarouselTeaKey) return;
    const hadNetHerb = Boolean(hoveredNetworkHerbKey);
    hoveredNetworkHerbKey = null;
    hideTooltip();
    charts.teaList?.clearExternalHighlight();
    charts.network?.clearHighlight();
    if (hadNetHerb) renderFrame();
  }

  function onTeaEnter(nodeEl, d, sourceStage) {
    const stage = resolveActiveStage(tlState.morphP);
    if (!stage || stage !== sourceStage) return;
    if (nodeEl.nextSibling && stage !== "ridgeline") nodeEl.parentNode.appendChild(nodeEl);

    const chart = charts[stage];
    const pos = chart?.getTeaPos(d.key) || { x: d.x ?? 0, y: d.y ?? 0, r: d.r ?? 13 };
    chart?.highlightByTea(d);

    const fields =
      stage === "ridgeline"
        ? {
            title: d.teaData.name,
            flavor: formatFlavorSummary(d.scores ?? charts.ridgeline.getTeaFlavorScores(d.key)),
            nature: formatTeaNature(d.natureScore ?? charts.beeswarm.getTeaScore(d.key), d.teaData),
          }
        : {
            title: d.teaData.name,
            proportion: formatFormulaRatio(d.teaData),
          };

    showTooltip(fields, pos.x - pos.r, pos.y - pos.r, pos.r * 2);
  }

  // --------------------------------------------------------------------------
  // Scrollytelling Card Positioning
  // --------------------------------------------------------------------------

  function positionScrollyBoxes() {
    if (!els.trackEl || !phaseProgressMap.size) return;
    const { vh } = getViewportSize();
    const trackH = els.trackEl.offsetHeight || vh * 16;
    const scrollDist = Math.max(1, trackH - vh);

    phaseProgressMap.forEach((progress, phase) => {
      const boxId = PHASE_TO_BOX_ID[phase];
      const boxEl = boxId ? shadowRoot.querySelector(`#${boxId}`) : null;
      if (!boxEl) return;
      const rawTop = progress * scrollDist + vh * 0.5;
      const halfBoxH = (boxEl.offsetHeight || 120) * 0.5 + 24;
      boxEl.style.top = `${clamp(rawTop, halfBoxH, trackH - halfBoxH)}px`;
    });
  }

  // --------------------------------------------------------------------------
  // Focus State & Frame Renderer
  // --------------------------------------------------------------------------

  function computeActiveFocusState(activeStage) {
    const { activeHerbSet, activeTeaKey, connectedHerbSet } = resolveStepHighlightSets(
      tlState.phase,
      state
    );

    els.beeswarmLayer
      ?.selectAll("g.beeswarm-tea-node")
      .classed("is-step-highlighted", (t) => Boolean(activeTeaKey && t.key === activeTeaKey))
      .classed("is-step-dimmed", (t) => Boolean(activeTeaKey && t.key !== activeTeaKey));

    // Active connection network logic across ALL frames where the tea list is visible (Frames 2, 3, 4)
    if (TEA_LIST_STAGES.has(activeStage)) {
      if (hoveredCarouselTeaKey) {
        const tea = state.teaByName.get(hoveredCarouselTeaKey);
        const herbSet = new Set((tea?.formula || []).map((f) => f.englat));
        const anchorPt = charts.teaList.getTeaAnchorInSvg(
          els.svg.node(),
          hoveredCarouselTeaKey,
          hoveredCarouselItemEl
        );
        charts.network.highlightTeaFromCarousel(hoveredCarouselTeaKey, anchorPt);
        return { focusedHerbs: herbSet, showNetHerbNames: true };
      }

      if (hoveredNetworkHerbKey) {
        return { focusedHerbs: new Set([hoveredNetworkHerbKey]), showNetHerbNames: true };
      }

      charts.teaList?.setStepHighlightTea(activeTeaKey || null);
      if (activeTeaKey && connectedHerbSet?.size) {
        const anchorPt = charts.teaList.getTeaAnchorInSvg(els.svg.node(), activeTeaKey, null);
        charts.network.highlightTeaFromCarousel(activeTeaKey, anchorPt);
        return { focusedHerbs: connectedHerbSet, showNetHerbNames: true };
      }

      charts.network.clearHighlight();
      return { focusedHerbs: activeHerbSet || null, showNetHerbNames: false };
    }

    charts.teaList?.setStepHighlightTea(null);
    charts.network?.clearHighlight();
    return { focusedHerbs: activeHerbSet || null, showNetHerbNames: false };
  }

  function renderFrame() {
    if (!els.drawerLayer || !data) return;

    const p = tlState.morphP;
    const bg = tlState.bgScale;
    const activeStage = resolveActiveStage(p);

    if (!activeStage) hideHoverGuides();

    p >= 3.1 && p <= 4.9 ? charts.beeswarm.wake(0.12) : charts.beeswarm.sleep();

    const { width, height, cabinetShiftX } = interpolateStageSize(p, charts);
    state.width = width;
    state.height = height;
    state.cabinetShiftX = cabinetShiftX;

    const bkBox = charts.cabinet.getBackdropBox();
    els.cabBkImg
      ?.attr("x", bkBox.x + cabinetShiftX)
      .attr("y", bkBox.y)
      .attr("width", bkBox.width)
      .attr("height", bkBox.height);
    setSvgLayerState(els.cabBkImg, tlState.cabBk);

    els.svg.attr("viewBox", `0 0 ${width} ${height}`).attr("width", width).attr("height", height);
    els.defs
      ?.select("#herbNodeClipRect")
      .attr("rx", 0.5 * tlState.circleRatio)
      .attr("ry", 0.5 * tlState.circleRatio);

    const drawersOp = tlState.drawers * bg;
    const drawersInteractive = bg > 0.65 && drawersOp > 0.2 && DRAWER_STAGES.has(activeStage);

    const teaListActive = TEA_LIST_STAGES.has(activeStage);
    const teaListOp = tlState.teaList * bg;

    setSvgLayerState(els.drawerLayer, drawersOp, drawersInteractive);
    charts.flavor.setVisibility(tlState.axes * bg);
    charts.teaList.setVisibility(teaListOp, teaListActive);
    charts.network.setVisibility(tlState.netLinks * bg, teaListActive);
    charts.beeswarm.setVisibility(tlState.beeswarm * bg, activeStage === "beeswarm");
    charts.ridgeline.setVisibility(tlState.ridgeline * bg, activeStage === "ridgeline");
    charts.ridgeline.setRiseProgress(tlState.rise);

    const { focusedHerbs, showNetHerbNames } = computeActiveFocusState(activeStage);
    const curHerbCenters = new Map();
    const curTeaCenters = new Map();
    const netLabelItems = [];
    const sqrTexOp = clamp(1 - tlState.herbImg, 0, 1);

    if (p < 4.2) {
      els.drawerLayer.selectAll("g.herb-drawer").each(function (d) {
        const key = d.data.englat;
        const { x0, y0, side } = interpolateHerbBox(p, key, charts, cabinetShiftX);
        const cornerR = side * 0.5 * tlState.circleRatio;
        const cx = x0 + side * 0.5;
        const cy = y0 + side * 0.5;
        curHerbCenters.set(key, { cx, cy, x0, y0, side });

        const hasFocus = Boolean(focusedHerbs?.size);
        const isFocused = hasFocus && focusedHerbs.has(key);
        const isDimmed = hasFocus && !isFocused;
        const dimMult = isDimmed ? (teaListActive ? 0.18 : 0.26) : 1;
        const nodeOp = bg * dimMult;
        // Keep all herb squares hoverable across tea-list stages even when a step highlight dims non-matching herbs
        const allowPointer =
          drawersInteractive && (teaListActive || (!isDimmed && nodeOp > 0.15));

        const g = d3
          .select(this)
          .attr("transform", `translate(${x0}, ${y0})`)
          .attr("data-cur-x0", x0)
          .attr("data-cur-y0", y0)
          .attr("data-cur-side", side);

        setSvgLayerState(g, nodeOp, allowPointer);

        const natColor = natureColorScale(d.data.nature);
        const squareBaseColor =
          tlState.natureReveal <= 0.001
            ? CABINET_UNCOLORED_FILL
            : tlState.natureReveal >= 0.999
              ? natColor
              : gsap.utils.interpolate(CABINET_UNCOLORED_FILL, natColor, tlState.natureReveal);

        const faceFill =
          tlState.herbImg >= 0.98
            ? "rgba(0, 0, 0, 0)"
            : gsap.utils.interpolate(squareBaseColor, "rgba(0, 0, 0, 0)", tlState.herbImg);

        g.select(".drawer-face")
          .attr("width", side)
          .attr("height", side)
          .attr("rx", cornerR)
          .attr("ry", cornerR)
          .attr("fill", faceFill)
          .classed("is-photo-circle", tlState.herbImg > 0.5);

        g.select(".drawer-sqr-img")
          .classed("is-hidden", sqrTexOp <= 0.01)
          .attr("opacity", sqrTexOp)
          .attr("width", side)
          .attr("height", side);

        g.select(".herb-node-img")
          .classed("is-hidden", tlState.herbImg <= 0.01)
          .attr("opacity", tlState.herbImg)
          .attr("width", side)
          .attr("height", side);

        if (showNetHerbNames && isFocused) netLabelItems.push({ key, x: cx, y: y0 - 4 });
      });
    }

    els.networkLabelsLayer
      ?.selectAll("text.net-connected-herb-label")
      .data(netLabelItems, (d) => d.key)
      .join("text")
      .attr("class", "net-connected-herb-label")
      .attr("x", (d) => d.x)
      .attr("y", (d) => d.y)
      .text((d) => d.key);

    if (p > 0.5) {
      charts.network.teaNodes.forEach((tn) =>
        curTeaCenters.set(tn.key, interpolateTeaCenter(p, tn, charts))
      );
      if (p < 4.2) charts.network.syncPositions(curHerbCenters);
      if (p > 3.0 && p < 4.95) charts.beeswarm.syncPositions(curTeaCenters);
      if (p > 4.0) charts.ridgeline.syncPositions(curTeaCenters);
    }
  }

  function buildMasterTimeline() {
    const prevProgress = masterTl?.scrollTrigger ? masterTl.scrollTrigger.progress : 0;
    masterTl?.scrollTrigger?.kill();
    masterTl?.kill();
    Object.assign(tlState, INITIAL_TL_STATE);

    const triggerTarget = els.trackEl || hostEl;
    if (!triggerTarget) return;

    const tl = gsap.timeline({
      defaults: { ease: "none" },
      onUpdate: renderFrame,
      scrollTrigger: {
        trigger: triggerTarget,
        start: "top top",
        end: "bottom bottom",
        scrub: 0.65,
        invalidateOnRefresh: true,
      },
    });

    const labelToPhase = [];

    const hold = (label, phase, dur = 1.5) => {
      // Skip registering holds whose text boxes aren't present in herbconn.html
      const boxId = PHASE_TO_BOX_ID[phase];
      const hasBox = boxId && shadowRoot.querySelector(`#${boxId}`);
      const half = dur * 0.5;
      tl.set(tlState, { phase })
        .to(tlState, { _hold: "+=0.5", duration: half })
        .addLabel(label)
        .to(tlState, { _hold: "+=0.5", duration: half });
      if (hasBox) labelToPhase.push([label, phase]);
    };

    const morph = (vars, dur = 1.3, midLabel = null, midPhase = null) => {
      tl.set(tlState, { phase: midPhase || "transition" });
      const tweenPos = tl.duration();
      tl.to(tlState, {
        ...vars,
        ease: "power1.inOut",
        duration: dur,
      });
      if (midLabel && midPhase) {
        const boxId = PHASE_TO_BOX_ID[midPhase];
        if (boxId && shadowRoot.querySelector(`#${boxId}`)) {
          tl.addLabel(midLabel, tweenPos + dur * 0.5);
          labelToPhase.push([midLabel, midPhase]);
        }
      }
      return tl;
    };

    // Frame 1 (morphP = 0): Frequency Cabinet (plain, 3:2 cabinet bg ON, tea list OFF)
    hold("stop_freq_cab_1", "between_cloud_cabinet", 1.6);
    if (PHASE_TO_BOX_ID.between_cloud_cabinet_2 && shadowRoot.querySelector(`#${PHASE_TO_BOX_ID.between_cloud_cabinet_2}`)) {
      hold("stop_freq_cab_2", "between_cloud_cabinet_2", 1.6);
    }

    // Frame 2 (morphP = 1): Circle Network (cabinet & 3:2 bg stay put, tea list + network links ON)
    morph({ morphP: 1, cabBk: 1, teaList: 1, netLinks: 1 }, 1.3);
    hold("stop_net_top", "f4_top", 1.5);
    hold("stop_net_141", "f4_tea_141", 1.5);
    hold("stop_net_17", "f4_tea_17", 1.5);

    // Frame 3 (morphP = 2): Flavor Chart (3:2 cabinet bg fades out, flavor layout + axes ON, tea list + network links STAY ON)
    morph(
      { morphP: 2, cabBk: 0, netLinks: 1, teaList: 1, axes: 1 },
      1.5,
      "trans_cf",
      "between_cabinet_flavor"
    );
    hold("stop_flavor_top", "f2_top", 1.5);
    if (PHASE_TO_BOX_ID.f2_mid_1 && shadowRoot.querySelector(`#${PHASE_TO_BOX_ID.f2_mid_1}`)) {
      hold("stop_flavor_m1", "f2_mid_1", 1.5);
    }
    if (PHASE_TO_BOX_ID.f2_mid_2 && shadowRoot.querySelector(`#${PHASE_TO_BOX_ID.f2_mid_2}`)) {
      hold("stop_flavor_m2", "f2_mid_2", 1.5);
    }
    hold("stop_flavor_sb", "f2_sweet_bitter", 1.6);

    // Frame 4 (morphP = 3): Nature Colors on Flavor Arrangement (tea list + network links STAY ON)
    morph({ morphP: 3, natureReveal: 1, netLinks: 1, teaList: 1 }, 1.2);
    hold("stop_nat_top", "f3_top", 1.5);
    hold("stop_nat_20", "f3_top20", 1.5);
    if (PHASE_TO_BOX_ID.f3_between_20_1 && shadowRoot.querySelector(`#${PHASE_TO_BOX_ID.f3_between_20_1}`)) {
      hold("stop_nat_mid", "f3_between_20_1", 1.5);
    }
    hold("stop_nat_1", "f3_top1", 1.5);

    // Frame 5 (morphP = 4): Donut Beeswarm (tea list & network links OFF)
    morph(
      { morphP: 4, axes: 0, teaList: 0, netLinks: 0, drawers: 0, beeswarm: 1 },
      1.8,
      "trans_nd",
      "between_network_donut"
    );
    hold("stop_donut_top", "f5_top", 1.5);
    hold("stop_donut_141", "f5_tea_141", 1.5);
    if (PHASE_TO_BOX_ID.f5_extra_1 && shadowRoot.querySelector(`#${PHASE_TO_BOX_ID.f5_extra_1}`)) {
      hold("stop_donut_ex1", "f5_extra_1", 1.5);
    }
    if (PHASE_TO_BOX_ID.f5_extra_2 && shadowRoot.querySelector(`#${PHASE_TO_BOX_ID.f5_extra_2}`)) {
      hold("stop_donut_ex2", "f5_extra_2", 1.5);
    }

    // Frame 6 (morphP = 5): Ribbon / Ridgeline (tea list & network links OFF)
    morph(
      { morphP: 5, beeswarm: 0, ridgeline: 1, rise: 1 },
      1.8,
      "trans_dr",
      "between_donut_ribbon"
    );
    hold("stop_ribbon_top", "f6_top", 1.5);
    if (PHASE_TO_BOX_ID.f6_extra_1 && shadowRoot.querySelector(`#${PHASE_TO_BOX_ID.f6_extra_1}`)) {
      hold("stop_ribbon_ex1", "f6_extra_1", 1.5);
    }
    if (PHASE_TO_BOX_ID.f6_extra_2 && shadowRoot.querySelector(`#${PHASE_TO_BOX_ID.f6_extra_2}`)) {
      hold("stop_ribbon_ex2", "f6_extra_2", 1.5);
    }
    if (PHASE_TO_BOX_ID.f6_extra_3 && shadowRoot.querySelector(`#${PHASE_TO_BOX_ID.f6_extra_3}`)) {
      hold("stop_ribbon_ex3", "f6_extra_3", 1.5);
    }

    masterTl = tl;
    const totalDur = tl.duration() || 1;
    phaseProgressMap = new Map(
      labelToPhase.map(([label, phase]) => [phase, (tl.labels[label] ?? 0) / totalDur])
    );
    positionScrollyBoxes();

    ScrollTrigger.refresh();
    if (prevProgress > 0) masterTl.progress(prevProgress);
    renderFrame();
  }

  function initDOM(ctnEl) {
    const ctn = d3.select(ctnEl);
    const svg = ctn.select("#baiziguiSvg");
    svg.selectAll("*").remove();

    const defs = svg.append("defs");
    defs
      .append("clipPath")
      .attr("id", "herbNodeRoundedClip")
      .attr("clipPathUnits", "objectBoundingBox")
      .append("rect")
      .attr("id", "herbNodeClipRect")
      .attr("width", 1)
      .attr("height", 1)
      .attr("rx", 0)
      .attr("ry", 0);

    const axesLayer = svg.append("g").attr("class", "flavor-axes-layer is-hidden");
    const cabinetBgLayer = svg.append("g").attr("class", "cabinet-bg-layer");
    const cabBkImg = cabinetBgLayer
      .append("image")
      .attr("class", "cabinet-bk-img")
      .attr("preserveAspectRatio", "xMidYMid meet");

    const drawerLayer = svg.append("g").attr("class", "cabinet-drawer-layer");
    const linksLayer = svg.append("g").attr("class", "network-links-layer is-hidden");
    const networkLabelsLayer = svg.append("g").attr("class", "network-labels-layer");
    const beeswarmLayer = svg.append("g").attr("class", "beeswarm-donut-layer is-hidden");
    const ridgelineLayer = svg.append("g").attr("class", "ridgeline-flavor-layer is-hidden");

    const tooltip = ctn.select("#herbTooltip");
    els = {
      ctnEl,
      trackEl: shadowRoot.querySelector("#scrollyTrack"),
      svg,
      defs,
      axesLayer,
      linksLayer,
      networkLabelsLayer,
      cabinetBgLayer,
      cabBkImg,
      drawerLayer,
      beeswarmLayer,
      ridgelineLayer,
      textBoxes: d3.select(shadowRoot).selectAll(".frame-textbox"),
      tooltip,
      ttDrawerCard: tooltip.select("#ttDrawerCard"),
      ttHerbImg: tooltip.select("#ttHerbImg"),
      ttDrawerUsage: tooltip.select("#ttDrawerUsage"),
      ttDrawerNature: tooltip.select("#ttDrawerNature"),
      ttDrawerFlavor: tooltip.select("#ttDrawerFlavor"),
      ttStandardBody: tooltip.select("#ttStandardBody"),
      ttTitle: tooltip.select("#ttTitle"),
      ttRowFlavor: tooltip.select("#ttRowFlavor"),
      ttValFlavor: tooltip.select("#ttValFlavor"),
      ttRowNature: tooltip.select("#ttRowNature"),
      ttValNature: tooltip.select("#ttValNature"),
      ttRowUsage: tooltip.select("#ttRowUsage"),
      ttValUsage: tooltip.select("#ttValUsage"),
      ttRowProportion: tooltip.select("#ttRowProportion"),
      ttValProportion: tooltip.select("#ttValProportion"),
    };

    ctn.on("mouseleave", () => {
      hideHoverGuides();
      renderFrame();
    });
  }

  function initCharts() {
    const hoverCallbacks = (stageName) => ({
      onTeaHover: (el, d, e) => e.buttons === 0 && onTeaEnter(el, d, stageName),
      onTeaLeave: () => hideHoverGuides(),
    });

    charts.teaList = TeaListChart({
      rootEl: shadowRoot,
      onTeaHover: (itemEl, d) => onCarouselTeaEnter(itemEl, d),
      onTeaLeave: () => onCarouselTeaLeave(),
    });
    charts.cabinet = CabinetChart();
    charts.flavor = FlavorChart({ axesLayer: els.axesLayer });
    charts.network = CircleNetworkChart({ linksLayer: els.linksLayer });
    charts.beeswarm = NetworkChart({
      defs: els.defs,
      beeswarmLayer: els.beeswarmLayer,
      onTick: renderFrame,
      ...hoverCallbacks("beeswarm"),
    });
    charts.ridgeline = RidgelineChart({
      defs: els.defs,
      ridgelineLayer: els.ridgelineLayer,
      ...hoverCallbacks("ridgeline"),
    });
  }

  function rebuildAll() {
    if (!data || !els.drawerLayer) return;

    const { width: stageW, height: stageH } = getStageBounds();
    const leaves = charts.cabinet.build(data.herbs, stageW, stageH, state.minVal, state.maxVal);

    if (URLS.cabBk) els.cabBkImg?.attr("href", toEnvUrl(URLS.cabBk));
    const sqrTexHref = toEnvUrl(URLS.cabSqr);

    charts.flavor.build(
      leaves,
      stageW,
      stageH,
      state.minVal,
      state.maxVal,
      charts.cabinet.cell,
      charts.cabinet.gap
    );
    charts.teaList.build(data.teas, stageW, stageH);
    charts.network.build(
      leaves,
      data.teas,
      stageW,
      stageH,
      charts.teaList.carouselBottomY,
      charts.cabinet
    );
    charts.beeswarm.build(leaves, data.teas, stageW, stageH);
    charts.ridgeline.build(leaves, data.teas, stageW, stageH);

    const drawers = els.drawerLayer
      .selectAll("g.herb-drawer")
      .data(leaves, (d) => d.data.englat)
      .join((enter) => {
        const g = enter.append("g").attr("class", "herb-drawer");
        g.append("rect").attr("class", "drawer-face");
        g.append("image")
          .attr("class", "drawer-sqr-img is-hidden")
          .attr("preserveAspectRatio", "xMidYMid meet")
          .attr("clip-path", "url(#herbNodeRoundedClip)");
        g.append("image")
          .attr("class", "herb-node-img")
          .attr("preserveAspectRatio", "xMidYMid meet")
          .attr("clip-path", "url(#herbNodeRoundedClip)");
        return g;
      });

    drawers.each(function (d) {
      const g = d3.select(this);
      g.select(".drawer-face").attr("fill", CABINET_UNCOLORED_FILL);
      g.select(".drawer-sqr-img").attr("href", sqrTexHref);
      const img = g.select(".herb-node-img").attr("href", d.data.herbImg || URLS.defaultHerb);
      bindImageFallback(img.node(), URLS.defaultHerb, "href");
    });

    drawers
      .on("mouseenter", function (e, d) {
        if (e.buttons === 0) onHerbEnter(this, d);
      })
      .on("mouseleave", () => onHerbLeave());

    renderFrame();
  }

  function initVisualization(graphData) {
    const ctnEl = shadowRoot.querySelector("#baiziguiCtn");
    if (!ctnEl) return;

    data = graphData;
    state.minVal = d3.min(data.herbs, (d) => d.count) || 1;
    state.maxVal = d3.max(data.herbs, (d) => d.count) || 1;
    state.top20Herbs = getTopUsedHerbs(data.herbs, 20);
    state.top1Herb = getTopUsedHerbs(data.herbs, 1);
    state.sweetBitterHerbs = new Set(
      data.herbs.filter((h) => hasSweetAndBitter(h.flavors)).map((h) => h.englat)
    );
    state.teaNameById = new Map(
      data.teas.filter((t) => t.id).map((t) => [String(t.id).trim(), t.name])
    );
    state.teaByName = new Map(data.teas.map((t) => [t.name, t]));

    initDOM(ctnEl);
    initCharts();
    rebuildAll();
    buildMasterTimeline();

    let { vw: lastVw, vh: lastVh } = getViewportSize();
    onResize = () => {
      const { vw, vh } = getViewportSize();
      if (Math.abs(vw - lastVw) < 2 && Math.abs(vh - lastVh) < 2) return;
      lastVw = vw;
      lastVh = vh;
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        rebuildAll();
        buildMasterTimeline();
      }, 120);
    };
    window.addEventListener("resize", onResize, { passive: true });
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    observer?.disconnect();
    clearTimeout(resizeTimer);
    masterTl?.scrollTrigger?.kill();
    masterTl?.kill();
    Object.values(charts).forEach((c) => c.destroy?.());
    if (onResize) window.removeEventListener("resize", onResize);
  }

async function mount() {
    shadowRoot.innerHTML = herbconnHTML;
    applyShadowStyles(shadowRoot, herbconnCSS);

    if (URLS.bkTxt) {
      setCssVars(hostEl, { "--bk-txt-url": `url("${toEnvUrl(URLS.bkTxt)}")` });
    }

    const graphData = await loadGraphDataset(toEnvUrl(URLS.csv));
    if (!destroyed && graphData?.herbs.length) initVisualization(graphData);
  }

  mount();

  return {
    get progress() {
      return tlState.morphP;
    },
    get data() {
      return data;
    },
    rebuild: rebuildAll,
    setProgress(p) {
      masterTl?.progress(clamp(p / MAX_MORPH_P, 0, 1));
    },
    destroy,
  };
}

if (!customElements.get("herbconn-vis")) {
  customElements.define(
    "herbconn-vis",
    class extends HTMLElement {
      connectedCallback() {
        this._vis = createHerbConnVis(this);
      }
      disconnectedCallback() {
        this._vis?.destroy();
      }
    }
  );
}