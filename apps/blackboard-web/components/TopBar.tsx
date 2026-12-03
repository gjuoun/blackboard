"use client";

import { Button } from "@gjuoun/bb-ui/components/ui/button";
import { cn } from "@gjuoun/bb-ui/lib/utils";
import { ChevronDown, House } from "lucide-react";
import { useEffect, useState } from "react";
import { sessionIdOf } from "@/lib/session-id";
import { useChrome, useIsDesktop } from "./chrome";
import { DocControls } from "./DocControls";
import { useNav } from "./nav";
import { WorkspaceBarControls } from "./WorkspaceBarControls";

/**
 * The bar across the top of the inbox, the workspace and a phone's doc page: the brand, then (on a
 * doc) the reader's controls. A DESKTOP DOC PAGE HAS NO BAR — its chrome lives in the left column
 * (`DocRail`), which is why this yields there: a 52px band over three columns whose whole content
 * was "Blackboard" once was pure waste (Jun, 2026-12-01).
 */
export function TopBar() {
  const { pathname, Link } = useNav();
  const chrome = useChrome();
  const desktop = useIsDesktop();
  const active = sessionIdOf(pathname);
  const doc = chrome.doc && chrome.doc.id === active ? chrome.doc : null;
  // The inbox owns the phone's bottom edge with its tab bar; the reading-tools pill must not sit on it.
  const onWorkspace = pathname.startsWith("/inbox") || pathname.startsWith("/workspace");
  // The inbox merges its header rows into this bar on desktop: the controls take the slot.
  const onInbox = pathname === "/inbox" || pathname === "/workspace";

  // Phone bottom bar: collapsed (a pill) or expanded (the icon row). The default look is CSS; this is only the tap state.
  const [expanded, setExpanded] = useState(false);
  // "Wrap code blocks" is a reading option for the whole page, so it rides on <html>.
  useEffect(() => {
    document.documentElement.toggleAttribute("data-wrap-code", chrome.wrapCode);
  }, [chrome.wrapCode]);
  // A desktop doc page is framed by its own column: no bar, and the rail carries the controls.
  if (desktop && active) return null;

  return (
    <header
      className="bg-background/90 border-border sticky top-0 z-30 flex h-[var(--bar-h)] items-center gap-1.5 border-b px-2 max-md:contents md:px-3 md:backdrop-blur"
      data-testid={onInbox ? "rw-header" : "top-bar"}
    >
      <Link
        href="/inbox"
        className="hidden items-center gap-2 px-1.5 text-[15px] font-bold md:flex"
        aria-label="Blackboard inbox"
      >
        <span className="bg-primary size-2.5 rotate-45 rounded-[2px]" />
        Blackboard
      </Link>

      {/* The inbox merges its workspace controls into this bar on desktop; other pages get a
          back link — a mail client has no tabs: open a row, read, go back. On a phone the back
          affordance leaves the top edge entirely: it is the home icon in the bottom bar. */}
      {onInbox ? (
        <WorkspaceBarControls />
      ) : (
        <Link
          href="/inbox"
          data-testid="back-to-inbox"
          className="text-muted-foreground hover:text-foreground hidden h-9 items-center gap-1 px-2 text-sm md:inline-flex"
        >
          ← Inbox
        </Link>
      )}

      {/* Phone: the actions leave the top bar for a fixed bottom box. It is a pill while collapsed and a full-width
          row once expanded (the expanded state is user interaction; the collapsed look is CSS keyed on data-expanded).
          The box is fixed, so it is not contained by the header, which is why the header drops its backdrop filter
          below 768px. From 768px the wrapper and its row are `display: contents` and the desktop bar lays out as before. */}
      <div
        data-testid="bar-actions"
        data-expanded={expanded}
        className={cn(
          "md:contents max-md:fixed max-md:inset-x-0 max-md:bottom-0 max-md:z-30 max-md:flex max-md:items-center max-md:gap-1 max-md:bg-background/95 max-md:border-border max-md:data-[expanded=true]:border-t max-md:px-2 max-md:pt-1.5 max-md:pb-[calc(0.375rem+env(safe-area-inset-bottom))] max-md:data-[expanded=false]:right-auto max-md:data-[expanded=false]:left-1/2 max-md:data-[expanded=false]:-translate-x-1/2 max-md:data-[expanded=false]:bottom-[calc(0.75rem+env(safe-area-inset-bottom))] max-md:data-[expanded=false]:rounded-full max-md:data-[expanded=false]:border max-md:data-[expanded=false]:px-1 max-md:data-[expanded=false]:pt-0 max-md:data-[expanded=false]:pb-0 max-md:data-[expanded=false]:shadow-md",
          onWorkspace && "max-md:hidden",
        )}
      >
        <div
          data-testid="bar-tools"
          data-expanded={expanded}
          className="md:contents max-md:flex max-md:flex-1 max-md:items-center max-md:justify-center max-md:gap-1 max-md:data-[expanded=false]:hidden"
        >
          {/* Phone only: the back-to-inbox affordance lives down here, not at the top edge —
              and it sits inside the same cluster as the reader's controls, not a cell of its own. */}
          {!onInbox ? (
            <Link
              href="/inbox"
              data-testid="bar-home"
              aria-label="Back to inbox"
              title="Back to inbox"
              className="text-muted-foreground hover:text-foreground inline-flex h-8 w-8 items-center justify-center rounded-md md:hidden"
            >
              <House className="size-4" />
            </Link>
          ) : null}
          <DocControls doc={doc} variant="bar" />
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          data-testid="bar-handle"
          aria-expanded={expanded}
          aria-label={expanded ? "Hide reading tools" : "Show reading tools"}
          title={expanded ? "Hide reading tools" : "Show reading tools"}
          onClick={() => setExpanded((v) => !v)}
          className={cn("md:hidden shrink-0", !expanded && "h-8 w-14 rounded-full")}
        >
          {expanded ? (
            <ChevronDown />
          ) : (
            <span className="bg-muted-foreground/50 h-1 w-8 rounded-full" aria-hidden />
          )}
        </Button>
      </div>
    </header>
  );
}
