import { useCallback, useEffect, useRef } from "react";
import type { GraphNode, NeighbourLink } from "../domain/types.js";

export type NodePanelProps = {
  node: GraphNode;
  neighbours: readonly NeighbourLink[];
  onSelectNeighbour: (nodeId: string) => void;
  onClose: () => void;
};

/**
 * Side panel for the selected node. Note text is rendered as React text
 * children only — never as HTML.
 *
 * Focus (finding 13): opening the panel or swapping to a neighbour moves
 * keyboard focus to the panel heading (so it is announced) instead of
 * leaving focus in the search box or dropping it on <body>; closing
 * restores focus to the control that invoked the panel.
 */
export function NodePanel({ node, neighbours, onSelectNeighbour, onClose }: NodePanelProps) {
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const restoreFocusRef = useRef<Element | null>(null);

  // Capture the invoking control before the heading takes focus (mount only).
  useEffect(() => {
    restoreFocusRef.current = document.activeElement;
  }, []);

  useEffect(() => {
    headingRef.current?.focus();
  }, [node.id]);

  const restoreFocus = useCallback((): void => {
    const target = restoreFocusRef.current;
    if (target instanceof HTMLElement && target.isConnected && target !== document.body) {
      target.focus();
    }
  }, []);

  // Closing by any route (close button, Escape, canvas) unmounts the panel:
  // put focus back on the invoking control.
  useEffect(() => {
    return () => {
      restoreFocus();
    };
  }, [restoreFocus]);

  const handleClose = (): void => {
    restoreFocus();
    onClose();
  };

  return (
    <aside data-testid="node-panel" className="node-panel" aria-label={`Details for ${node.title}`}>
      <button
        type="button"
        className="node-panel-close"
        aria-label="Close panel"
        onClick={handleClose}
      >
        ×
      </button>
      <h2 data-testid="node-panel-title" tabIndex={-1} ref={headingRef}>
        {node.title}
      </h2>
      <p className="node-panel-source">
        {node.source}
        {node.stale ? " · STALE" : ""}
        {node.ghost ? " · referenced but missing" : ""}
      </p>
      <p data-testid="node-panel-text" className="node-panel-text">
        {node.snippet}
      </p>
      <h3 className="node-panel-links-heading">Neighbours</h3>
      <ul data-testid="node-links" className="node-links">
        {neighbours.map((neighbour) => (
          <li key={`${neighbour.index}-${neighbour.node.id}`}>
            <button type="button" onClick={() => onSelectNeighbour(neighbour.node.id)}>
              <span className="neighbour-type">{neighbour.edgeType}</span>
              {neighbour.node.title}
            </button>
          </li>
        ))}
      </ul>
    </aside>
  );
}
