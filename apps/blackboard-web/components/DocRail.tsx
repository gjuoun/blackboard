"use client";

import { Button } from "@gjuoun/bb-ui/components/ui/button";
import { cn } from "@gjuoun/bb-ui/lib/utils";
import { House, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import type { ReactNode } from "react";
import type { DocInfo } from "./chrome";
import { togglePanel } from "./chrome";
import { DocControls } from "./DocControls";
import { useNav } from "./nav";

type Props = {
  doc: DocInfo;
  /** The reader closed Contents: the column keeps a 44px strip so the brand and the tools stay reachable. */
  collapsed: boolean;
  toc: ReactNode;
  /** The drag grip, drawn over the column's right edge. */
  children?: ReactNode;
};

/**
 * The doc page's left column, and the whole of its chrome on desktop: the brand and the way back at
 * the top, Contents in the middle, the reading tools pinned to the bottom edge. It replaces the
 * full-width top bar, which spent a 52px band across three columns to say "Blackboard" once
 * (Jun, 2026-12-01). Phone pages keep the bar — the column has no room there.
 */
export function DocRail({ doc, collapsed, toc, children }: Props) {
  const { Link } = useNav();
  return (
    <aside
      data-testid="toc-panel"
      data-collapsed={collapsed}
      className="border-border relative hidden border-r md:sticky md:top-0 md:flex md:h-[100dvh] md:flex-col md:overflow-x-clip"
    >
      <div
        data-testid="rail-head"
        className={cn(
          "border-border flex shrink-0 items-center border-b",
          collapsed ? "flex-col gap-0.5 py-1.5" : "h-[52px] gap-1 px-2",
        )}
      >
        <Link
          href="/inbox"
          aria-label="Blackboard inbox"
          className={cn(
            "flex items-center gap-2 text-[15px] font-bold",
            collapsed ? "h-8 justify-center px-2" : "px-1.5",
          )}
        >
          <span className="bg-primary size-2.5 shrink-0 rotate-45 rounded-[2px]" />
          {!collapsed ? "Blackboard" : null}
        </Link>
        <Link
          href="/inbox"
          data-testid="back-to-inbox"
          aria-label="Back to inbox"
          title="Back to inbox"
          className={cn(
            "text-muted-foreground hover:text-foreground inline-flex size-8 items-center justify-center rounded-md",
            !collapsed && "ml-auto",
          )}
        >
          <House className="size-4" aria-hidden />
        </Link>
        <Button
          variant="ghost"
          size="icon-sm"
          data-testid="rail-collapse"
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          aria-pressed={collapsed}
          onClick={() => togglePanel("toc", true)}
          className="shrink-0"
        >
          {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
        </Button>
      </div>

      {collapsed ? (
        <div className="flex-1" />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-3 pt-4 pb-3">{toc}</div>
      )}

      <div
        data-testid="rail-foot"
        className={cn("border-border shrink-0 border-t", collapsed ? "px-1 py-2.5" : "px-1.5 py-2")}
      >
        <DocControls doc={doc} variant="rail" vertical={collapsed} />
      </div>
      {children}
    </aside>
  );
}
