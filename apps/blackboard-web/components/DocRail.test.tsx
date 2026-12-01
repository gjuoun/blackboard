import { describe, expect, test } from "bun:test";

import { renderToStaticMarkup } from "react-dom/server";
import { TestNav } from "@/test/nav";
import { DocRail } from "./DocRail";

const DOC = { id: "118d065fcf", path: "/x.md", title: "Doc", readable: true, hasToc: true, open: 2 };

function render(over: { collapsed?: boolean } = {}) {
  return renderToStaticMarkup(
    <TestNav pathname="/s/118d065fcf">
      <DocRail doc={DOC} collapsed={over.collapsed ?? false} toc={<nav data-testid="toc">Contents</nav>}>
        <span data-testid="resizer" />
      </DocRail>
    </TestNav>,
  );
}

/**
 * The rail is the whole of a desktop doc page's chrome: brand and the way back on top, Contents in
 * the middle, the reading tools at the bottom edge. The top bar must not also render them.
 */
describe("DocRail", () => {
  test("the head carries the brand and one back link", () => {
    const html = render();
    expect(html).toContain('data-testid="rail-head"');
    expect(html).toContain('aria-label="Blackboard inbox"');
    expect(html.match(/data-testid="back-to-inbox"/g)?.length).toBe(1);
    expect(html).toContain("Blackboard");
  });

  test("the tools sit in the foot, once each", () => {
    const html = render();
    expect(html).toContain('data-testid="rail-foot"');
    expect(html).toContain('data-testid="rail-tools"');
    for (const id of ["toggle-toc", "toggle-comments", "bar-menu"]) {
      expect(html.match(new RegExp(`data-testid="${id}"`, "g"))?.length).toBe(1);
    }
    expect(html).toContain('data-testid="open-reading-settings"');
  });

  test("Contents scrolls between the head and the foot", () => {
    const html = render();
    const at = (needle: string) => html.indexOf(needle);
    expect(at('data-testid="rail-head"')).toBeLessThan(at('data-testid="toc"'));
    expect(at('data-testid="toc"')).toBeLessThan(at('data-testid="rail-foot"'));
    expect(at('data-testid="rail-foot"')).toBeLessThan(at('data-testid="resizer"'));
  });

  test("collapsed keeps the brand and the tools, drops the list", () => {
    const html = render({ collapsed: true });
    expect(html).toContain('data-collapsed="true"');
    expect(html).not.toContain('data-testid="toc"');
    expect(html).toContain('data-testid="toggle-toc"');
    expect(html).toContain('aria-label="Back to inbox"');
  });
});
