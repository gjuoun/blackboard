"use client";

import { Button } from "@gjuoun/bb-ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@gjuoun/bb-ui/components/ui/dropdown-menu";
import { cn } from "@gjuoun/bb-ui/lib/utils";
import { ListTree, MessageSquare, MoreHorizontal } from "lucide-react";
import { copyText } from "@/lib/clipboard";
import type { DocInfo } from "./chrome";
import { setChrome, togglePanel, useChrome, useIsDesktop } from "./chrome";
import { useNav } from "./nav";
import { ReadingSettings } from "./ReadingSettings";

type Props = {
  doc: DocInfo | null;
  /** `bar` is the phone bar's icon row; `rail` is the desktop left column's footer. */
  variant: "bar" | "rail";
  /** Rail only: the column is collapsed to an icon strip, so the buttons stack. */
  vertical?: boolean;
  className?: string;
};

/**
 * The reader's controls — Contents, Comments, reading settings, ⋯ — as one group, because they
 * live in two places: the phone's bottom bar and the desktop left column's footer. Only one copy
 * is mounted at a time: `TopBar` yields on a desktop doc page, where `DocRail` carries them.
 */
export function DocControls({ doc, variant, vertical = false, className }: Props) {
  const chrome = useChrome();
  const desktop = useIsDesktop();
  const { Link } = useNav();
  const copy = (text: string) => void navigator.clipboard?.writeText(text);
  const copyTitle = () => {
    if (doc) void copyText(doc.title);
  };
  const docToggles = (
    <>
      <DropdownMenuCheckboxItem
        checked={chrome.showResolved}
        onCheckedChange={(v) => setChrome({ showResolved: v })}
      >
        Show resolved comments
      </DropdownMenuCheckboxItem>
      <DropdownMenuCheckboxItem checked={chrome.wrapCode} onCheckedChange={(v) => setChrome({ wrapCode: v })}>
        Wrap code blocks
      </DropdownMenuCheckboxItem>
    </>
  );

  return (
    <div
      data-testid={variant === "rail" ? "rail-tools" : undefined}
      className={cn("flex items-center gap-0.5", vertical && "flex-col gap-1", className)}
    >
      {doc?.readable ? (
        <>
          {variant === "bar" ? (
            <span className="bg-border hidden h-5 w-px shrink-0 md:block" aria-hidden />
          ) : null}
          {/* Desktop folds the rail from the head's collapse button, so the Contents toggle only
              still earns a slot on the phone, where the sheet is the only way to reach the TOC. */}
          {doc.hasToc && variant === "bar" ? (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-pressed={desktop ? chrome.tocOpen : chrome.sheet === "toc"}
              aria-label="Contents"
              title="Contents"
              data-testid="toggle-toc"
              onClick={() => togglePanel("toc", desktop)}
              className={cn(
                "shrink-0",
                (desktop ? chrome.tocOpen : chrome.sheet === "toc") && "bg-card border-border border",
              )}
            >
              <ListTree />
            </Button>
          ) : null}
        </>
      ) : null}
      {/* Every session kind carries comments, so the comments toggle is not gated on readability.
        A code file (readable=false) still has no TOC button above. */}
      {doc ? (
        <Button
          variant="ghost"
          size={variant === "rail" ? "icon-sm" : "sm"}
          aria-pressed={desktop ? chrome.cmOpen : chrome.sheet === "cm"}
          aria-label="Comments"
          title="Comments"
          data-testid="toggle-comments"
          onClick={() => togglePanel("cm", desktop)}
          className={cn(
            "shrink-0",
            variant === "bar" && "gap-1.5 px-2",
            variant === "rail" && "relative",
            (desktop ? chrome.cmOpen : chrome.sheet === "cm") && "bg-card border-border border",
          )}
        >
          <MessageSquare />
          {doc.open > 0 ? (
            variant === "rail" ? (
              // The rail's button is a fixed square: the count rides its corner instead of widening it,
              // which would shove the icon off centre on the 40px strip.
              <span className="bg-primary-soft text-primary absolute -top-1 -right-1 rounded-full px-1 text-[10px] leading-[15px] font-semibold">
                {doc.open}
              </span>
            ) : (
              <span className="bg-primary-soft text-primary rounded-full px-1.5 text-xs leading-[18px] font-semibold">
                {doc.open}
              </span>
            )
          ) : null}
        </Button>
      ) : null}

      {/* Reading settings live with the tools at every width: one icon keeps the palette and font
        controls one click away on a phone without a duplicate entry in the ⋯ menu. */}
      <ReadingSettings />

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="More"
            title="More"
            data-testid="bar-menu"
            className={cn("shrink-0", !doc && "max-md:hidden")}
          >
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align={variant === "rail" ? "start" : "end"} className="w-64">
          {/* Phone: the document title heads the menu, and the menu holds only what a phone reader needs. */}
          {variant === "bar" ? (
            <div className="md:hidden">
              {doc ? (
                <>
                  <DropdownMenuLabel
                    className="text-foreground line-clamp-2 py-1.5 text-sm leading-snug font-semibold whitespace-normal"
                    data-testid="menu-title"
                  >
                    {doc.title}
                  </DropdownMenuLabel>
                  <DropdownMenuItem asChild>
                    <Link href="/inbox">← Inbox</Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => copy(window.location.href)}>Copy link</DropdownMenuItem>
                  <DropdownMenuItem onSelect={copyTitle}>Copy title</DropdownMenuItem>
                  <DropdownMenuSeparator />
                  {docToggles}
                </>
              ) : null}
            </div>
          ) : null}
          {/* Desktop: the menu as it was. */}
          <div className={variant === "bar" ? "max-md:hidden" : undefined}>
            {doc ? (
              <>
                <DropdownMenuLabel>This document</DropdownMenuLabel>
                <DropdownMenuItem inset onSelect={() => copy(doc.path)}>
                  Copy file path
                </DropdownMenuItem>
                <DropdownMenuItem inset onSelect={copyTitle}>
                  Copy title
                </DropdownMenuItem>
                {docToggles}
                <DropdownMenuSeparator />
              </>
            ) : null}
            <DropdownMenuItem onSelect={() => history.back()}>Back</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => history.forward()}>Forward</DropdownMenuItem>
          </div>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
