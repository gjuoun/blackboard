import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, useRef } from "react";
import type { RenderedComment } from "@/lib/comment-markdown";
import { awaitCommentItem, useDocAnchors } from "./useDocAnchors";

// This file needs a real DOM (a click hits text by caret position) and a React root that flushes
// state the way the browser does; the rest of the suite runs without either. Both stay local here.

const DOC = "the cache is warm";
const COMMENT: RenderedComment = {
  id: "c1",
  quote: { exact: "cache", prefix: "the ", suffix: " is" },
  body: "note",
  author: "jun",
  createdAt: "2026-11-02T09:00:00.000Z",
  status: "open",
  replies: [],
  html: "<p>note</p>",
};

type Api = ReturnType<typeof useDocAnchors>;

let createRoot: typeof import("react-dom/client").createRoot;
let container: HTMLElement;
let root: { render: (n: React.ReactNode) => void; unmount: () => void } | null = null;

/** Point the caret at `offset` of the doc's text, which is what a real click resolves to. */
const hitAt = (offset: number) => {
  document.caretRangeFromPoint = () => {
    const range = document.createRange();
    range.setStart(document.querySelector("[data-doc-body]")?.firstChild as Node, offset);
    return range;
  };
};

/** Click the doc body at `offset` and hand the handler a mouse event it can read. */
const click = (el: Api, offset: number) => {
  hitAt(offset);
  el.onDocClick({ clientX: 0, clientY: 0 } as React.MouseEvent<HTMLElement>);
};

/** The Comments surface's item, mounted the way a panel that just opened mounts it. */
const mountItem = (id: string) => {
  const item = document.createElement("li");
  item.setAttribute("data-testid", "comment-item");
  item.setAttribute("data-id", id);
  item.tabIndex = -1;
  document.body.append(item);
  return item;
};

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Render the hook with the surface closed: no comment item exists yet. */
async function render(over: { onReveal?: () => void } = {}) {
  const seen: { api: Api | null; reveals: number } = { api: null, reveals: 0 };
  function Harness() {
    const bodyRef = useRef<HTMLDivElement>(null);
    const api = useDocAnchors({
      comments: [COMMENT],
      html: `<p>${DOC}</p>`,
      bodyRef,
      virt: { textMap: () => null },
      virtVersion: 0,
      revealComments: () => {
        seen.reveals += 1;
        over.onReveal?.();
      },
    });
    seen.api = api;
    return (
      <div ref={bodyRef} data-doc-body>
        {DOC}
      </div>
    );
  }
  await act(async () => {
    root?.render(<Harness />);
  });
  return { seen, api: () => seen.api as Api };
}

beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://localhost:38770/" });
  // happy-dom has no layout, so it cannot resolve a point to a caret: the test answers that
  // question itself. `scrollIntoView` has nothing to scroll either; both are the element's own
  // behaviour, not the hook's.
  delete (document as unknown as { caretPositionFromPoint?: unknown }).caretPositionFromPoint;
  (HTMLElement.prototype as HTMLElement & { scrollIntoView: () => void }).scrollIntoView = () => {};
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  createRoot = (await import("react-dom/client")).createRoot;
});

beforeEach(async () => {
  document.body.innerHTML = "";
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterAll(async () => {
  // Unmount inside act so the hook's cleanups (the wait, the flash timer) run before the DOM the
  // scheduler reads goes away with the registrator.
  await act(async () => root?.unmount());
  root = null;
  GlobalRegistrator.unregister();
});

describe("a click on a commented passage", () => {
  test("asks for the Comments surface and lands on the item that mounts", async () => {
    const { seen, api } = await render();

    await act(async () => click(api(), 6));
    expect(seen.reveals).toBe(1);
    // The ring is painted before the surface exists: the item's first render already has it.
    expect(api().activeId).toBe("c1");
    expect(api().flashId).toBeNull();

    const item = mountItem("c1");
    await act(async () => wait(80));
    expect(document.activeElement).toBe(item);
    expect(api().flashId).toBe("c1");
    // One reveal, one landing: the wait resolves once and stops.
    expect(seen.reveals).toBe(1);
  });

  test("a click on plain text opens nothing", async () => {
    const { seen, api } = await render();

    await act(async () => click(api(), 1));
    expect(seen.reveals).toBe(0);
    expect(api().activeId).toBeNull();

    mountItem("c1");
    await act(async () => wait(80));
    expect(api().flashId).toBeNull();
  });

  test("with the surface already open the item is focused without waiting again", async () => {
    const item = mountItem("c1");
    const { api } = await render();

    await act(async () => click(api(), 6));
    expect(document.activeElement).toBe(item);
    expect(api().flashId).toBe("c1");
  });
});

describe("the wait for a mounting item", () => {
  test("resolves once the item appears", async () => {
    const found: { item: HTMLElement | null } = { item: null };
    awaitCommentItem("c2", (item) => {
      found.item = item;
    });
    expect(found.item).toBeNull();
    const item = mountItem("c2");
    await wait(80);
    expect(found.item).toBe(item);
  });

  test("a cancel stops it: an item that mounts after unmount is never touched", async () => {
    let calls = 0;
    const cancel = awaitCommentItem("c3", () => {
      calls += 1;
    });
    cancel();
    mountItem("c3");
    await wait(80);
    expect(calls).toBe(0);
  });
});
