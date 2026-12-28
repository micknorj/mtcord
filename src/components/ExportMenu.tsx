import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

export interface ExportMenuProps {
  disabled: boolean;
  onExportJson: () => void;
  onDownloadMedia: () => void;
  onDownloadFiles: () => void;
}

export function ExportMenu({
  disabled,
  onExportJson,
  onDownloadMedia,
  onDownloadFiles,
}: ExportMenuProps) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  useEffect(() => {
    if (!open) return;

    function handlePointerDown(event: PointerEvent) {
      const target = event.target;
      if (target instanceof Node && !containerRef.current?.contains(target)) {
        setOpen(false);
      }
    }

    function handleKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    }

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  function focusItem(index: number) {
    const items = menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
    if (!items || items.length === 0) return;
    const bounded = ((index % items.length) + items.length) % items.length;
    items[bounded]?.focus();
  }

  function handleTriggerKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      const targetIndex = event.key === "ArrowDown" ? 0 : 2;
      window.requestAnimationFrame(() => focusItem(targetIndex));
    }
  }

  function handleMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const items = menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
    if (!items || items.length === 0) return;
    const activeIndex = Array.from(items).findIndex((item) => item === document.activeElement);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      focusItem(activeIndex < 0 ? 0 : activeIndex + 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      focusItem(activeIndex < 0 ? items.length - 1 : activeIndex - 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      focusItem(0);
    } else if (event.key === "End") {
      event.preventDefault();
      focusItem(items.length - 1);
    } else if (event.key === "Tab") {
      setOpen(false);
    }
  }

  function choose(action: () => void) {
    setOpen(false);
    action();
  }

  return (
    <div ref={containerRef} className={`export-menu${open ? " is-open" : ""}`}>
      <button
        ref={triggerRef}
        type="button"
        className="btn subtle export-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
        onKeyDown={handleTriggerKeyDown}
      >
        Export
      </button>
      {open && (
        <div
          ref={menuRef}
          id={menuId}
          className="menu-items"
          role="menu"
          aria-label="Export options"
          onKeyDown={handleMenuKeyDown}
        >
          <button type="button" role="menuitem" onClick={() => choose(onExportJson)}>
            Export JSON
          </button>
          <button type="button" role="menuitem" onClick={() => choose(onDownloadMedia)}>
            Download Media
          </button>
          <button type="button" role="menuitem" onClick={() => choose(onDownloadFiles)}>
            Download Files
          </button>
        </div>
      )}
    </div>
  );
}
