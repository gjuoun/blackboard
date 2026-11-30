import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { clampScale, decorateMermaidBlock, fitBox, MAX_SCALE, MIN_SCALE } from "./mermaid-zoom";

// This file needs a layout-free DOM for the overlay's node work; the rest of the suite runs without
// one. Registering here (and unregistering after) keeps that a property of this file alone.
beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:38770/" }));
afterAll(() => {
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  GlobalRegistrator.unregister();
});

const DIAGRAM =
  '<svg id="bb-mermaid-1" viewBox="0 0 400 200" style="max-width: 400px"><style>#bb-mermaid-1 .node { fill: red; }</style><text class="node">a</text></svg>';

/** A rendered diagram block, exactly the markup `renderMermaidIn` leaves behind. */
function setup() {
  const block = document.createElement("div");
  block.className = "mermaid-block is-rendered";
  block.dataset.testid = "mermaid";
  const source = document.createElement("pre");
  source.className = "mermaid-src";
  source.textContent = "flowchart LR";
  const holder = document.createElement("div");
  holder.className = "mermaid-svg";
  holder.innerHTML = DIAGRAM;
  block.append(source, holder);
  document.body.append(block);
  decorateMermaidBlock(block);
  const inline = holder.querySelector("svg") as SVGSVGElement;
  // happy-dom keeps an innerHTML-parsed <style> without its text; a browser keeps it. Writing it
  // here is what the browser already has, and it is what the copy has to carry over.
  const style = inline.querySelector("style") as SVGStyleElement | null;
  if (style) style.textContent = "#bb-mermaid-1 .node { fill: red; }";
  return { block, inline };
}

const overlay = () => document.querySelector<HTMLElement>("[data-testid=mermaid-zoom]");
const click = (el: Element) => el.dispatchEvent(new MouseEvent("click", { bubbles: true }));

function pointer(type: string, x: number, y: number, buttons = 1): Event {
  const event = new Event(type, { bubbles: true });
  Object.defineProperty(event, "clientX", { value: x });
  Object.defineProperty(event, "clientY", { value: y });
  Object.defineProperty(event, "buttons", { value: buttons });
  return event;
}

beforeEach(() => {
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  document.body.innerHTML = "";
});

describe("the fitted size", () => {
  test("a diagram is scaled up to the stage it is given", () => {
    expect(fitBox({ width: 400, height: 200 }, { width: 1000, height: 700 })).toEqual({
      width: 952,
      height: 476,
    });
  });

  test("a diagram larger than the stage is scaled down", () => {
    const box = fitBox({ width: 4000, height: 2000 }, { width: 1000, height: 700 });
    expect(box.width).toBeLessThanOrEqual(1000);
    expect(box.height).toBeLessThanOrEqual(700);
  });

  test("the zoom is bounded at both ends", () => {
    expect(clampScale(0.0001)).toBe(MIN_SCALE);
    expect(clampScale(500)).toBe(MAX_SCALE);
    expect(clampScale(Number.NaN)).toBe(1);
  });
});

describe("the fullscreen preview", () => {
  test("the expand affordance opens the overlay with a copy of the diagram", () => {
    const { block, inline } = setup();
    const button = block.querySelector<HTMLElement>("[data-testid=mermaid-expand]");
    expect(button).not.toBeNull();
    click(button as HTMLElement);

    const root = overlay();
    expect(root).not.toBeNull();
    expect(root?.getAttribute("role")).toBe("dialog");
    expect(root?.getAttribute("aria-modal")).toBe("true");
    const shown = root?.querySelector<SVGSVGElement>("[data-testid=mermaid-zoom-pan] svg");
    expect(shown).not.toBeNull();
    expect(shown).not.toBe(inline);
    expect(shown?.getAttribute("viewBox")).toBe("0 0 400 200");
    // Mermaid's own rules follow the copy: the id they are scoped to was rewritten.
    expect(shown?.id).toBe("bb-mermaid-1-zoom");
    expect(shown?.querySelector("style")?.textContent).toContain("#bb-mermaid-1-zoom .node");
  });

  test("clicking the drawing itself opens it too", () => {
    const { inline } = setup();
    click(inline);
    expect(overlay()).not.toBeNull();
  });

  test("the inline diagram keeps its size, style and place while the overlay is open", () => {
    const { block, inline } = setup();
    const before = inline.outerHTML;
    click(block.querySelector("[data-testid=mermaid-expand]") as HTMLElement);
    expect(overlay()).not.toBeNull();
    expect(inline.outerHTML).toBe(before);
    expect(inline.getAttribute("transform")).toBeNull();
    const pan = document.querySelector("[data-testid=mermaid-zoom-pan]") as HTMLElement;
    expect(pan.style.transform).toBe("");
  });

  test("Escape closes it", () => {
    setup();
    click(document.querySelector("[data-testid=mermaid-expand]") as HTMLElement);
    expect(overlay()).not.toBeNull();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(overlay()).toBeNull();
  });

  test("the close button closes it", () => {
    setup();
    click(document.querySelector("[data-testid=mermaid-expand]") as HTMLElement);
    click(document.querySelector("[data-testid=mermaid-zoom-close]") as HTMLElement);
    expect(overlay()).toBeNull();
  });

  test("a click on the stage closes it, a drag does not", () => {
    setup();
    click(document.querySelector("[data-testid=mermaid-expand]") as HTMLElement);
    const stage = document.querySelector("[data-testid=mermaid-zoom-stage]") as HTMLElement;
    stage.dispatchEvent(pointer("pointerdown", 100, 100));
    stage.dispatchEvent(pointer("pointermove", 160, 140));
    click(stage);
    expect(overlay()).not.toBeNull();
    stage.dispatchEvent(pointer("pointerdown", 100, 100));
    click(stage);
    expect(overlay()).toBeNull();
  });

  test("the page stops scrolling while it is open and gets its scroll back after", () => {
    setup();
    window.scrollTo(0, 320);
    const scrolledTo = window.scrollY;
    click(document.querySelector("[data-testid=mermaid-expand]") as HTMLElement);
    expect(document.documentElement.style.overflow).toBe("hidden");
    expect(window.scrollY).toBe(scrolledTo);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(document.documentElement.style.overflow).toBe("");
    expect(window.scrollY).toBe(scrolledTo);
  });

  test("a second diagram replaces the first overlay instead of stacking one", () => {
    setup();
    const second = setup();
    click(document.querySelector("[data-testid=mermaid-expand]") as HTMLElement);
    click(second.block.querySelector("[data-testid=mermaid-expand]") as HTMLElement);
    expect(document.querySelectorAll("[data-testid=mermaid-zoom]")).toHaveLength(1);
  });
});
