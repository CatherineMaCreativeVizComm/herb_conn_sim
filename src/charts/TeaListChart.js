import * as d3 from "d3";
import {
  clamp,
  safeNum,
  cloneTemplate,
  setCssVars,
  clientToSvgPoint,
} from "../utils.js";

const CAROUSEL_TOP_OFFSET = 12;

export function TeaListChart({ rootEl, onTeaHover, onTeaLeave }) {
  const wrapNode = rootEl.querySelector("#teaCreditsViewport");
  const trackNode = rootEl.querySelector("#teaCreditsTrack");
  const wrap = d3.select(wrapNode);
  const track = d3.select(trackNode);

  let width = 0;
  let height = 0;
  let carouselW = 0;
  let carouselH = 0;
  let isInteractive = false;
  let isHoverPaused = false;
  let isExternalPaused = false;

  const setDimmed = (predicate) =>
    track.selectAll("div.tea-credit-item").classed("is-dimmed", predicate);

  function rectToAnchorPoint(svgNode, rect, wrapRect) {
    const clientX = rect.left + Math.min(rect.width * 0.35, 50);
    const clientY = clamp(rect.bottom - 1, wrapRect.top + 6, wrapRect.bottom - 2);
    return clientToSvgPoint(svgNode, clientX, clientY);
  }

  function build(teas, stageWidth, stageHeight) {
    width = safeNum(stageWidth, 960);
    height = safeNum(stageHeight, 560);
    carouselW = clamp(Math.min(width * 0.9, 1200), 320, 1200);
    carouselH = clamp(height * 0.22, 88, 170);

    setCssVars(wrapNode, {
      "--carousel-w": `${carouselW}px`,
      "--carousel-h": `${carouselH}px`,
    });

    const sortedTeas = [...(teas || [])].sort((a, b) => d3.ascending(a.name, b.name));
    const staticItems = sortedTeas.map((tea, idx) => ({
      uid: `${tea.id || tea.name}-${idx}`,
      key: tea.name,
      name: tea.name,
      teaData: tea,
    }));

    const items = track
      .selectAll("div.tea-credit-item")
      .data(staticItems, (d) => d.uid)
      .join((enter) => enter.append(() => cloneTemplate(rootEl, "#teaCreditItemTpl")));

    items.each(function (d) {
      d3.select(this).select(".tea-credit-name").text(d.name);
    });

    const clearHoverState = () => {
      isHoverPaused = false;
      setDimmed(false);
      onTeaLeave?.();
    };

    items
      .on("mouseenter", function (event, d) {
        if (!isInteractive) return;
        event.stopPropagation();
        isExternalPaused = false;
        isHoverPaused = true;
        setDimmed((item) => item.key !== d.key);
        onTeaHover?.(this, d, event);
      })
      .on("mouseleave", (event) => {
        if (!isInteractive) return;
        event.stopPropagation();
        clearHoverState();
      });

    wrap.on("mouseleave", () => {
      if (isInteractive && isHoverPaused) clearHoverState();
    });
  }

  function findBestTeaElements(teaKeySet, wrapRect) {
    const wrapMidY = (wrapRect.top + wrapRect.bottom) * 0.5;
    const bestByTea = new Map();

    track.selectAll("div.tea-credit-item").each(function (d) {
      if (!teaKeySet.has(d.key)) return;
      const r = this.getBoundingClientRect();
      const isVisible = r.bottom >= wrapRect.top + 3 && r.top <= wrapRect.bottom - 3;
      const dist = Math.abs((r.top + r.bottom) * 0.5 - wrapMidY);
      const prev = bestByTea.get(d.key);

      if (
        !prev ||
        (isVisible && !prev.isVisible) ||
        (isVisible === prev.isVisible && dist < prev.dist)
      ) {
        bestByTea.set(d.key, { rect: r, isVisible, dist });
      }
    });

    return bestByTea;
  }

  return {
    get width() {
      return width;
    },
    get height() {
      return height;
    },
    get carouselBottomY() {
      const actualH = wrapNode?.getBoundingClientRect()?.height || carouselH;
      return CAROUSEL_TOP_OFFSET + actualH;
    },
    build,
    getTeaAnchorInSvg(svgNode, teaName, hoveredEl = null) {
      const fallback = { x: width * 0.5, y: CAROUSEL_TOP_OFFSET + carouselH };
      const wrapRect = wrapNode?.getBoundingClientRect();
      if (!svgNode || !wrapRect) return fallback;

      if (hoveredEl) return rectToAnchorPoint(svgNode, hoveredEl.getBoundingClientRect(), wrapRect);
      if (!teaName) return fallback;

      const match = findBestTeaElements(new Set([teaName]), wrapRect).get(teaName);
      return match ? rectToAnchorPoint(svgNode, match.rect, wrapRect) : fallback;
    },
    getVisibleTeaAnchorsInSvg(svgNode, teaKeySet) {
      const wrapRect = wrapNode?.getBoundingClientRect();
      if (!svgNode || !teaKeySet?.size || !wrapRect || wrapRect.height <= 0) return [];

      const anchors = [];
      findBestTeaElements(teaKeySet, wrapRect).forEach(({ rect }, teaName) => {
        anchors.push({ teaName, ...rectToAnchorPoint(svgNode, rect, wrapRect) });
      });
      return anchors;
    },
    pauseAndHighlightTeas(teaKeySet) {
      if (isHoverPaused) return;
      isExternalPaused = true;
      const hasMatches = Boolean(teaKeySet?.size);
      setDimmed((d) => (hasMatches ? !teaKeySet.has(d.key) : true));
    },
    clearExternalHighlight() {
      if (!isExternalPaused) return;
      isExternalPaused = false;
      if (!isHoverPaused) setDimmed(false);
    },
    setStepHighlightTea(teaName) {
      if (!isHoverPaused && !isExternalPaused) {
        setDimmed((d) => Boolean(teaName && d.key !== teaName));
      }
    },
    setVisibility(opacity, interactive = false) {
      const op = safeNum(opacity, 0);
      const visible = op > 0.005;
      const wasInteractive = isInteractive;
      isInteractive = Boolean(interactive && op > 0.4);

      setCssVars(wrapNode, { "--carousel-op": op });
      wrap.classed("is-hidden", !visible).classed("is-interactive", isInteractive);

      if (wasInteractive && !isInteractive) {
        isHoverPaused = false;
        isExternalPaused = false;
        setDimmed(false);
      }
    },
    destroy() {
      isInteractive = false;
      isHoverPaused = false;
      isExternalPaused = false;
      track.selectAll("*").remove();
    },
  };
}