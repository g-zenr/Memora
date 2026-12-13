import { useState } from "react";
import type { GraphCounts } from "../domain/graph.js";
import { isTogglePressed } from "../state/viewState.js";
import type { ToggleKey, ViewState } from "../state/viewState.js";

export type GroupColorLegendEntry = {
  group: string;
  color: string;
};

export type ControlsProps = {
  view: ViewState;
  counts: GraphCounts;
  visibleNodeCount: number;
  visibleEdgeCount: number;
  /** Colour-by-group legend entries; omitted renders no legend. */
  groupColors?: readonly GroupColorLegendEntry[];
  onToggle: (key: ToggleKey) => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFit: () => void;
};

type ToggleConfig = {
  key: ToggleKey;
  testId: string;
  label: string;
  count: number | null;
};

function ToggleButton({
  config,
  pressed,
  onToggle,
}: {
  config: ToggleConfig;
  pressed: boolean;
  onToggle: (key: ToggleKey) => void;
}) {
  return (
    <button
      type="button"
      className="toggle-pill"
      data-testid={config.testId}
      aria-pressed={pressed}
      onClick={() => onToggle(config.key)}
    >
      {config.label}
      {config.count !== null ? (
        <>
          {" "}
          <span className="toggle-count">{config.count}</span>
        </>
      ) : null}
    </button>
  );
}

/**
 * The Motion pill lives in the top bar (rendered by App via this component)
 * so it stays easy to find even with the filter panel collapsed — crucial
 * when the OS starts the app with motion off (prefers-reduced-motion).
 */
export function MotionToggle({
  view,
  onToggle,
}: {
  view: ViewState;
  onToggle: (key: ToggleKey) => void;
}) {
  return (
    <button
      type="button"
      className={view.motion ? "motion-toggle" : "motion-toggle motion-toggle--off"}
      data-testid="toggle-motion"
      aria-pressed={view.motion}
      onClick={() => onToggle("motion")}
    >
      <span aria-hidden="true">{view.motion ? "●" : "○"}</span> Motion
    </button>
  );
}

/**
 * Floating chrome around the canvas: a collapsible filter panel (pill
 * toggles grouped Links / View / Nodes plus the group legend), zoom/fit
 * buttons floating bottom-right, and a small stats line bottom-left.
 * The panel starts open and can be collapsed with the Filters button.
 */
export function Controls({
  view,
  counts,
  visibleNodeCount,
  visibleEdgeCount,
  groupColors = [],
  onToggle,
  onZoomIn,
  onZoomOut,
  onFit,
}: ControlsProps) {
  const [panelOpen, setPanelOpen] = useState(true);

  const linkToggles: ToggleConfig[] = [
    { key: "explicit", testId: "toggle-explicit", label: "Explicit", count: counts.explicit },
    { key: "lexical", testId: "toggle-lexical", label: "Lexical", count: counts.lexical },
    { key: "semantic", testId: "toggle-semantic", label: "Semantic", count: counts.semantic },
    { key: "weak", testId: "toggle-weak", label: "Weak", count: counts.weak },
    { key: "arrows", testId: "toggle-arrows", label: "Arrows", count: null },
  ];
  const viewToggles: ToggleConfig[] = [
    { key: "3d", testId: "toggle-3d", label: "3D", count: null },
  ];
  const nodeToggles: ToggleConfig[] = [
    { key: "ghosts", testId: "toggle-ghosts", label: "Ghosts", count: counts.ghosts },
    { key: "orphans", testId: "toggle-orphans", label: "Orphans", count: counts.orphans },
    { key: "stale", testId: "toggle-stale", label: "Stale", count: counts.stale },
    {
      key: "hide-orphans",
      testId: "toggle-hide-orphans",
      label: "Hide orphans",
      count: counts.orphans,
    },
  ];

  const renderGroup = (heading: string, toggles: ToggleConfig[]) => (
    <div className="filter-group">
      <h3 className="filter-group-heading">{heading}</h3>
      <div className="filter-group-pills">
        {toggles.map((config) => (
          <ToggleButton
            key={config.key}
            config={config}
            pressed={isTogglePressed(view, config.key)}
            onToggle={onToggle}
          />
        ))}
      </div>
    </div>
  );

  return (
    <>
      <div className="filter-dock">
        <button
          type="button"
          className="filters-toggle"
          data-testid="filters-toggle"
          aria-expanded={panelOpen}
          aria-controls="filter-panel"
          onClick={() => setPanelOpen((open) => !open)}
        >
          Filters <span aria-hidden="true">{panelOpen ? "▾" : "▸"}</span>
        </button>
        {panelOpen ? (
          <div className="filter-panel" id="filter-panel">
            {renderGroup("Links", linkToggles)}
            {renderGroup("View", viewToggles)}
            {renderGroup("Nodes", nodeToggles)}
            {groupColors.length > 0 ? (
              <div className="filter-group">
                <h3 className="filter-group-heading">Groups</h3>
                <ul
                  className="group-legend"
                  data-testid="group-legend"
                  aria-label="Node colours by group"
                >
                  {groupColors.map((entry) => (
                    <li key={entry.group} className="group-legend-item">
                      <span
                        className="group-legend-swatch"
                        style={{ backgroundColor: entry.color }}
                        aria-hidden="true"
                      />
                      {entry.group}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="zoom-controls" role="group" aria-label="Zoom controls">
        <button type="button" data-testid="btn-zoom-out" aria-label="Zoom out" onClick={onZoomOut}>
          −
        </button>
        <button type="button" data-testid="btn-zoom-in" aria-label="Zoom in" onClick={onZoomIn}>
          +
        </button>
        <button type="button" data-testid="btn-fit" onClick={onFit}>
          Fit
        </button>
      </div>

      <p className="stats-line">
        <span>
          Visible nodes <span data-testid="visible-nodes">{visibleNodeCount}</span>
        </span>
        <span>
          Visible edges <span data-testid="visible-edges">{visibleEdgeCount}</span>
        </span>
        <span className="semantic-note">Semantic = TF-IDF word vectors, not neural embeddings</span>
      </p>
    </>
  );
}
