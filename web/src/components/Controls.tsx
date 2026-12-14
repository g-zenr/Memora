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
  /** Settings panel visibility, owned by App (the top-bar Settings button). */
  settingsOpen: boolean;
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
 * The settings panel (closed by default; opened by the one Settings
 * button in the top bar), zoom/fit buttons floating bottom-right, and a
 * compact footer inside the panel with the visible counts and the
 * semantic-edge note. The panel stays mounted while closed (hidden), so
 * every toggle and count keeps a stable test hook; opening the panel is
 * only a visibility change.
 */
export function Controls({
  view,
  counts,
  visibleNodeCount,
  visibleEdgeCount,
  groupColors = [],
  settingsOpen,
  onToggle,
  onZoomIn,
  onZoomOut,
  onFit,
}: ControlsProps) {
  const linkToggles: ToggleConfig[] = [
    { key: "explicit", testId: "toggle-explicit", label: "Explicit", count: counts.explicit },
    { key: "lexical", testId: "toggle-lexical", label: "Lexical", count: counts.lexical },
    { key: "semantic", testId: "toggle-semantic", label: "Semantic", count: counts.semantic },
    { key: "weak", testId: "toggle-weak", label: "Weak", count: counts.weak },
    { key: "arrows", testId: "toggle-arrows", label: "Arrows", count: null },
  ];
  const viewToggles: ToggleConfig[] = [
    { key: "3d", testId: "toggle-3d", label: "3D", count: null },
    { key: "motion", testId: "toggle-motion", label: "Motion", count: null },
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
        <div className="filter-panel" id="settings-panel" hidden={!settingsOpen}>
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
          <p className="panel-counts">
            <span>
              Nodes <span data-testid="visible-nodes">{visibleNodeCount}</span>
            </span>
            <span>
              Edges <span data-testid="visible-edges">{visibleEdgeCount}</span>
            </span>
          </p>
          <p className="semantic-note">Semantic = TF-IDF word vectors, not neural embeddings</p>
        </div>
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
    </>
  );
}
