// The bundled layouts as a choice of pictures: the first page of the same
// sample paper in each (public/layouts, drawn by `pnpm thumbnails` in
// packages/core), its name and a few words. A radio group: arrow keys move
// the choice, as they do between radio buttons.
import { useLingui } from "@lingui/react";
import { LAYOUT_ORDER, type BundledLayoutName } from "@mdbase-writer/core/layouts";
import { useRef, type KeyboardEvent } from "react";

import { layoutDescription, templateName } from "./names.js";

export function layoutThumbnail(layout: string): string {
  return `${import.meta.env.BASE_URL}layouts/${layout}.png`;
}

export function isBundledLayout(layout: string): layout is BundledLayoutName {
  return (LAYOUT_ORDER as readonly string[]).includes(layout);
}

export function LayoutGallery({ value, onChange, label, compact = false }: {
  /** The chosen layout; nothing is shown as chosen when it is not a bundled one. */
  value: string;
  onChange(layout: BundledLayoutName): void;
  label: string;
  /** Smaller pictures, for the settings sheet. */
  compact?: boolean;
}) {
  useLingui();
  const group = useRef<HTMLDivElement>(null);
  const focusable = isBundledLayout(value) ? value : LAYOUT_ORDER[0];
  const move = (event: KeyboardEvent<HTMLButtonElement>, from: number) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    const to = step === undefined ? (event.key === "Home" ? 0 : event.key === "End" ? LAYOUT_ORDER.length - 1 : -1) : (from + step + LAYOUT_ORDER.length) % LAYOUT_ORDER.length;
    if (to < 0) return;
    event.preventDefault();
    const next = LAYOUT_ORDER[to]!;
    onChange(next);
    group.current?.querySelector<HTMLButtonElement>(`[data-layout="${next}"]`)?.focus();
  };
  return (
    <div ref={group} role="radiogroup" aria-label={label} className={compact ? "layout-gallery is-compact" : "layout-gallery"}>
      {LAYOUT_ORDER.map((layout, i) => (
        <button
          key={layout}
          type="button"
          role="radio"
          aria-checked={layout === value}
          tabIndex={layout === focusable ? 0 : -1}
          data-layout={layout}
          className="layout-option"
          onClick={() => onChange(layout)}
          onKeyDown={(event) => move(event, i)}
        >
          <img src={layoutThumbnail(layout)} alt="" loading="lazy" decoding="async" />
          <span className="layout-name">{templateName(layout)}</span>
          {!compact && <span className="layout-note">{layoutDescription(layout)}</span>}
        </button>
      ))}
    </div>
  );
}
