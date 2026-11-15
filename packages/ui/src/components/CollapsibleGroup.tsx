/**
 * CollapsibleGroup — a front-page device group with a toggle in its
 * heading. Starts collapsed; the choice is remembered per group in this
 * browser.
 */
import { useState, type ReactNode } from "react";
import { Icon } from "./Icon";
import "./CollapsibleGroup.css";

function storageKey(id: string): string {
  return `robot-console.group.${id}.open`;
}

function readOpen(id: string): boolean | undefined {
  try {
    const raw = window.localStorage.getItem(storageKey(id));
    return raw === null ? undefined : raw === "1";
  } catch {
    return undefined;
  }
}

function writeOpen(id: string, open: boolean): void {
  try {
    window.localStorage.setItem(storageKey(id), open ? "1" : "0");
  } catch {
    // A browser that refuses storage just forgets the choice.
  }
}

export interface CollapsibleGroupProps {
  id: string;
  title: string;
  /** Shown next to the title while collapsed, e.g. how many items are hidden. */
  count?: number;
  defaultOpen?: boolean;
  className?: string;
  ariaLabel?: string;
  hint?: ReactNode;
  /** Rendered in the heading beside the toggle, outside the toggle button. */
  headerAction?: ReactNode;
  children: ReactNode;
}

export function CollapsibleGroup({ id, title, count, defaultOpen = false, className, ariaLabel, hint, headerAction, children }: CollapsibleGroupProps) {
  const [open, setOpen] = useState<boolean>(() => readOpen(id) ?? defaultOpen);
  const contentId = `devices-group-${id}-content`;
  function toggle(): void {
    const next = !open;
    setOpen(next);
    writeOpen(id, next);
  }
  return (
    <section
      className={`devices-group devices-group-collapsible${className ? ` ${className}` : ""}`}
      id={`group-${id}`}
      aria-label={ariaLabel ?? title}
      data-testid={`devices-group-${id}`}
    >
      <h2 className="devices-group-heading">
        <button
          type="button"
          className="devices-group-toggle lg-group"
          data-testid={`devices-group-toggle-${id}`}
          aria-expanded={open}
          aria-controls={contentId}
          onClick={toggle}
        >
          <span className="devices-group-arrow" aria-hidden="true">
            <Icon name="chevron" size={16} />
          </span>
          {title}
          {!open && count !== undefined && (
            <span className="devices-group-count lg-group__n">
              <span className="devices-group-paren">(</span>
              {count}
              <span className="devices-group-paren">)</span>
            </span>
          )}
        </button>
        {headerAction}
      </h2>
      <div id={contentId} className="devices-group-content" data-testid={`devices-group-${id}-content`} hidden={!open}>
        {hint}
        {children}
      </div>
    </section>
  );
}
