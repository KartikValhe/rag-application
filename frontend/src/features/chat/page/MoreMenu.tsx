import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { Ellipsis } from "lucide-react";
import { cn } from "@/utils/cn";
import { useChatLabels } from "../i18n/useChatLabels";

export interface MoreMenuItem {
  id: string;
  /** The text of the item (from the label table). */
  label: string;
  icon?: React.ReactNode;
  /** Shown but off. A disabled item cannot be pressed and does not take the focus. */
  disabled?: boolean;
  onSelect: () => void;
}

export interface MoreMenuProps {
  items: readonly MoreMenuItem[];
}

const ICON_BUTTON =
  "inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full text-text-muted transition-colors hover:bg-surface-hover hover:text-text focus:outline-none focus-visible:ring-2 focus-visible:ring-primary";

// A small menu opened by an icon button (step 6b-13). The name of the button and of the menu is the label "menu.more". The pop-up hangs under its button in the top bar; it is the one pop-up of the page.
//  - The button has aria-haspopup="menu", aria-expanded and aria-controls. It opens on press (and on Enter and Space, which press it).
//  - Opening puts the focus on the first item that can be used (or on the menu itself when none can). Arrow keys, Home and End move
//    between the items that can be used. Tab leaves the menu and closes it.
//  - Escape closes it and the focus goes back to the button. An outside press closes it too, and the focus goes back to the button
//    unless the press already put it on something else.
//  - Choosing an item closes the menu, puts the focus on the button FIRST, and then runs the item, so a dialog that the item opens
//    remembers the button (not an item that is about to disappear) as the place to give the focus back to.
export const MoreMenu: React.FC<MoreMenuProps> = ({ items }) => {
  const { t } = useChatLabels();
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const enabledItems = useCallback((): HTMLButtonElement[] => Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? []), []);

  const close = useCallback((returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) buttonRef.current?.focus();
  }, []);

  // Opening: the focus goes into the menu.
  useEffect(() => {
    if (!open) return;
    const first = enabledItems()[0];
    (first ?? menuRef.current)?.focus();
  }, [open, enabledItems]);

  // An outside press closes the menu.
  useEffect(() => {
    if (!open) return;
    const onPress = (event: Event) => {
      if (wrapperRef.current && event.target instanceof Node && wrapperRef.current.contains(event.target)) return;
      setOpen(false);
      // Once the press has done its own work: if nothing took the focus, the button gets it back.
      window.setTimeout(() => {
        if (document.activeElement === null || document.activeElement === document.body) buttonRef.current?.focus();
      }, 0);
    };
    document.addEventListener("pointerdown", onPress);
    document.addEventListener("mousedown", onPress);
    return () => {
      document.removeEventListener("pointerdown", onPress);
      document.removeEventListener("mousedown", onPress);
    };
  }, [open]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (!open) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (event.key === "Tab") {
      close(false);
      return;
    }
    const usable = enabledItems();
    if (usable.length === 0) return;
    const index = usable.indexOf(document.activeElement as HTMLButtonElement);
    let next: number | null = null;
    if (event.key === "ArrowDown") next = index < 0 ? 0 : (index + 1) % usable.length;
    else if (event.key === "ArrowUp") next = index <= 0 ? usable.length - 1 : index - 1;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = usable.length - 1;
    if (next !== null) {
      event.preventDefault();
      usable[next].focus();
    }
  };

  return (
    <div ref={wrapperRef} className="relative" onKeyDown={onKeyDown}>
      <button
        ref={buttonRef}
        type="button"
        aria-label={t("menu.more")}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        className={ICON_BUTTON}
        onClick={() => setOpen((value) => !value)}
      >
        <Ellipsis className="h-5 w-5" aria-hidden="true" />
      </button>
      {open ? (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={t("menu.more")}
          tabIndex={-1}
          className="absolute right-0 top-full z-20 mt-1 min-w-[12rem] rounded-lg border border-border bg-surface-card p-1 shadow-sm focus:outline-none"
        >
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              className={cn(
                "flex min-h-[44px] w-full items-center gap-2 rounded-md px-3 text-left text-sm text-text transition-colors hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent",
              )}
              onClick={() => {
                close(true);
                item.onSelect();
              }}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
};
