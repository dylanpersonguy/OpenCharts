import type { ReactNode } from "react";

/**
 * Every stylesheet rule is scoped under `.opencharts` (see postcss.config.js),
 * and that element is rendered by `<OpenChartsProvider>`. The compliance gate
 * sits OUTSIDE the provider, so its overlays need their own scope root or none
 * of their classes apply. `display: contents` keeps this wrapper out of layout:
 * the root's own rules (full height, background) never paint, while the theme
 * variables still inherit.
 */
export function StyleScope({ children }: { children: ReactNode }) {
  return (
    <div className="opencharts" style={{ display: "contents" }}>
      {children}
    </div>
  );
}
