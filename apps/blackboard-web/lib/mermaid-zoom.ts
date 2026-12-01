/**
 * The fullscreen diagram preview. The doc body is server HTML with no React boundary around a
 * diagram, so this file is plain DOM, the same shape as `lib/virtualize-dom.ts`. Opening copies the
 * already-rendered `svg` into a fixed overlay and hands the copy to Panzoom: `mermaid.render` never
 * runs a second time, and the inline diagram is never mutated, so closing leaves the page as it was.
 */
import type { PanzoomObject } from "@panzoom/panzoom";

/** The overlay's zoom range, relative to the fitted size — scale 1 means "fits the screen". */
export const MIN_SCALE = 0.1;
export const MAX_SCALE = 10;
/** Air between the diagram and the viewport edge. `.mermaid-zoom-stage` pads by the same number. */
export const STAGE_PAD = 24;
/** A click that travelled further than this was a drag, not a request to close. */
const DRAG_SLOP = 4;

const ICON_EXPAND =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="M21 3l-7 7"/><path d="M3 21l7-7"/></svg>';
const ICON_CLOSE =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';

export type Box = { width: number; height: number };

/** The overlay's bounded zoom: a stray wheel delta or a pinch can never invert or explode it. */
export function clampScale(scale: number): number {
  if (!Number.isFinite(scale) || scale <= 0) return 1;
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

/** The diagram's fitted size inside the stage, keeping its aspect ratio and never exceeding 10x. */
export function fitBox(diagram: Box, stage: Box, pad = STAGE_PAD): Box {
  const width = Math.max(1, stage.width - pad * 2);
  const height = Math.max(1, stage.height - pad * 2);
  if (!(diagram.width > 0 && diagram.height > 0)) return { width, height };
  const fit = clampScale(Math.min(width / diagram.width, height / diagram.height));
  return { width: Math.round(diagram.width * fit), height: Math.round(diagram.height * fit) };
}

/** The diagram's own size: its viewBox when it has one, else the box it was laid out in. */
function diagramBox(svg: SVGSVGElement): Box {
  const view = svg.viewBox?.baseVal;
  if (view && view.width > 0 && view.height > 0) return { width: view.width, height: view.height };
  const rect = svg.getBoundingClientRect();
  return { width: rect.width, height: rect.height };
}

/**
 * Mermaid scopes its stylesheet with the diagram's id (`#bb-mermaid-7 .node { … }`), so the copy
 * carries the rules over by giving itself a new id and rewriting every reference to the old one.
 */
function cloneForOverlay(source: SVGSVGElement): SVGSVGElement {
  const clone = source.cloneNode(true) as SVGSVGElement;
  const id = source.id;
  if (!id) return clone;
  const next = `${id}-zoom`;
  clone.id = next;
  for (const style of clone.querySelectorAll("style")) {
    style.textContent = style.textContent?.replaceAll(`#${id}`, `#${next}`) ?? "";
  }
  return clone;
}

/* ---- the affordance on the inline diagram ---- */

/** Add the corner expand button and the click-to-open handler to a rendered diagram block. */
export function decorateMermaidBlock(block: HTMLElement): void {
  if (block.querySelector("[data-testid=mermaid-expand]")) return;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "mermaid-expand";
  button.dataset.testid = "mermaid-expand";
  button.setAttribute("aria-label", "Open diagram fullscreen");
  button.title = "Open diagram fullscreen";
  button.innerHTML = ICON_EXPAND;
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    openFromBlock(block);
  });
  block.append(button);
  // Clicking the drawing itself opens it too, but a link inside the diagram keeps its own meaning.
  block.addEventListener("click", (event) => {
    if ((event.target as Element | null)?.closest("button, a")) return;
    openFromBlock(block);
  });
}

/** A block that has not rendered yet — or failed — has no diagram to show. */
function openFromBlock(block: HTMLElement): void {
  const svg = block.querySelector<SVGSVGElement>(".mermaid-svg svg");
  if (svg) openMermaidZoom(svg);
}

/* ---- the overlay ---- */

export type MermaidZoom = { close: () => void };

/** One preview at a time: opening a second diagram closes the first. */
let current: MermaidZoom | null = null;

function barButton(label: string, markup: string, testid: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "mermaid-zoom-btn";
  button.dataset.testid = testid;
  button.setAttribute("aria-label", label);
  button.title = label;
  button.innerHTML = markup;
  return button;
}

/**
 * Open `source` fullscreen. The overlay owns its own DOM and its own transform: the inline diagram
 * keeps its layout, position and scroll offsets, and closing restores the page's scroll behaviour.
 */
export function openMermaidZoom(source: SVGSVGElement, label = "Diagram preview"): MermaidZoom {
  current?.close();
  const restoreFocus = document.activeElement as HTMLElement | null;

  const root = document.createElement("div");
  root.className = "mermaid-zoom";
  root.dataset.testid = "mermaid-zoom";
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.setAttribute("aria-label", label);

  const scrim = document.createElement("div");
  scrim.className = "mermaid-zoom-scrim";
  scrim.dataset.testid = "mermaid-zoom-scrim";

  const stage = document.createElement("div");
  stage.className = "mermaid-zoom-stage";
  stage.dataset.testid = "mermaid-zoom-stage";

  const pan = document.createElement("div");
  pan.className = "mermaid-zoom-pan";
  pan.dataset.testid = "mermaid-zoom-pan";

  const clone = cloneForOverlay(source);
  const fit = fitBox(diagramBox(source), { width: window.innerWidth, height: window.innerHeight });
  clone.style.removeProperty("max-width");
  clone.style.maxWidth = "none";
  clone.setAttribute("width", String(fit.width));
  clone.setAttribute("height", String(fit.height));
  pan.append(clone);
  stage.append(pan);

  const bar = document.createElement("div");
  bar.className = "mermaid-zoom-bar";
  const resetButton = barButton("Reset zoom", "Reset", "mermaid-zoom-reset");
  const closeButton = barButton("Close preview", ICON_CLOSE, "mermaid-zoom-close");
  bar.append(resetButton, closeButton);
  root.append(scrim, stage, bar);

  // Lock the page without moving it: the scroll offset is untouched, only the scrollbar's gutter is
  // paid back so the doc does not shift sideways under the overlay.
  const html = document.documentElement;
  const beforeOverflow = html.style.overflow;
  const beforePadding = html.style.paddingRight;
  const gutter = window.innerWidth - html.clientWidth;
  html.style.overflow = "hidden";
  if (gutter > 0) html.style.paddingRight = `${gutter}px`;

  document.body.append(root);

  let panzoom: PanzoomObject | null = null;
  let closed = false;
  let downX = 0;
  let downY = 0;
  let dragged = false;

  const onPointerDown = (event: PointerEvent) => {
    downX = event.clientX;
    downY = event.clientY;
    dragged = false;
  };
  const onPointerMove = (event: PointerEvent) => {
    if (dragged || !event.buttons) return;
    if (Math.abs(event.clientX - downX) > DRAG_SLOP || Math.abs(event.clientY - downY) > DRAG_SLOP) {
      dragged = true;
    }
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    close();
  };
  const onStageClick = () => {
    if (dragged) return;
    close();
  };
  const onWheel = (event: WheelEvent) => {
    panzoom?.zoomWithWheel(event);
  };
  const resetView = () => {
    panzoom?.zoom(1, { animate: false, force: true });
    panzoom?.pan(0, 0, { animate: false });
  };

  function close() {
    if (closed) return;
    closed = true;
    panzoom?.destroy();
    stage.removeEventListener("wheel", onWheel);
    stage.removeEventListener("pointerdown", onPointerDown);
    stage.removeEventListener("pointermove", onPointerMove);
    stage.removeEventListener("click", onStageClick);
    window.removeEventListener("keydown", onKey);
    root.remove();
    html.style.overflow = beforeOverflow;
    html.style.paddingRight = beforePadding;
    if (restoreFocus?.isConnected) restoreFocus.focus({ preventScroll: true });
    current = null;
  }

  window.addEventListener("keydown", onKey);
  stage.addEventListener("pointerdown", onPointerDown);
  stage.addEventListener("pointermove", onPointerMove);
  stage.addEventListener("click", onStageClick);
  scrim.addEventListener("click", close);
  closeButton.addEventListener("click", close);
  resetButton.addEventListener("click", resetView);
  closeButton.focus({ preventScroll: true });

  // Panzoom reads `window` at import, so it is loaded when a diagram is actually opened. Until it
  // lands the diagram is still shown at its fitted size — only the gesture handling arrives late.
  void import("@panzoom/panzoom").then(({ default: Panzoom }) => {
    // The overlay can be gone again before the chunk lands; a detached element has no gestures.
    if (closed || !pan.isConnected) return;
    panzoom = Panzoom(pan, { minScale: MIN_SCALE, maxScale: MAX_SCALE, cursor: "grab" });
    stage.addEventListener("wheel", onWheel, { passive: false });
  });

  current = { close };
  return current;
}
