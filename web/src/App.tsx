import type { ChangeEvent } from "react";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { Controls } from "./components/Controls.js";
import { GraphCanvas } from "./components/GraphCanvas.js";
import type { GraphCanvasDebugInfo, GraphCanvasHandle } from "./components/GraphCanvas.js";
import { NodePanel } from "./components/NodePanel.js";
import { SearchBox } from "./components/SearchBox.js";
import { UploadDrawer } from "./components/UploadDrawer.js";
import {
  dedupeFullTextResults,
  degreesByNodeId,
  graphCounts,
  groupColorMap,
  neighboursOf,
  searchNodes,
  visibleEdges,
  visibleNodes,
} from "./domain/graph.js";
import type { GraphNode, GraphPayload, NodePosition } from "./domain/types.js";
import { useFullTextSearch } from "./hooks/useFullTextSearch.js";
import { useGraphPolling } from "./hooks/useGraphPolling.js";
import { useUploads } from "./hooks/useUploads.js";
import { createInitialViewState, viewReducer } from "./state/viewState.js";
import type { ToggleKey } from "./state/viewState.js";

declare global {
  interface Window {
    memoraDebug?: {
      positions: () => Record<string, NodePosition>;
      screenPositions: () => Record<string, { x: number; y: number }>;
      mainClusterIds: () => string[];
    };
  }
}

/**
 * Root component. State ownership (docs/GRAPH_APP.md):
 * server data = polling hook, view options + selection = the one reducer,
 * everything shown is derived with the pure functions in domain/graph.
 */
/** OS reduced-motion preference, read once for the lazy initial state. */
function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export default function App() {
  // Finding 2: start in 2D with motion off when the OS asks for reduced
  // motion, instead of hard-coding an auto-rotating 3D first paint.
  const [view, dispatch] = useReducer(viewReducer, prefersReducedMotion(), (reducedMotion) =>
    createInitialViewState(reducedMotion),
  );
  const { state: polling, refresh } = useGraphPolling();
  const [uploadOpen, setUploadOpen] = useState(false);
  // Settings panel is closed by default: the resting screen is just the
  // graph, the search box, Add files and this one Settings button.
  const [settingsOpen, setSettingsOpen] = useState(false);
  const uploads = useUploads({ active: uploadOpen, onSaved: refresh });
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const dragCounterRef = useRef(0);

  const payload: GraphPayload | null = polling.kind === "loading" ? null : polling.payload;
  const loadError: string | null = polling.kind === "error" ? polling.message : null;

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const graphHandleRef = useRef<GraphCanvasHandle | null>(null);
  const positionsRef = useRef<Map<string, NodePosition>>(new Map());
  const canvasDebugRef = useRef<GraphCanvasDebugInfo | null>(null);

  const degrees = useMemo(
    () => (payload === null ? new Map<string, number>() : degreesByNodeId(payload)),
    [payload],
  );
  const counts = useMemo(
    () =>
      payload === null
        ? {
            explicit: 0,
            lexical: 0,
            semantic: 0,
            weak: 0,
            ghosts: 0,
            orphans: 0,
            stale: 0,
          }
        : graphCounts({ payload, degrees }),
    [payload, degrees],
  );

  const visibleNodeList: GraphNode[] = useMemo(
    () =>
      payload === null
        ? []
        : visibleNodes({
            payload,
            degrees,
            options: {
              showGhosts: view.showGhosts,
              orphansOnly: view.orphansOnly,
              staleOnly: view.staleOnly,
              hideOrphans: view.hideOrphans,
            },
          }),
    [payload, degrees, view.showGhosts, view.orphansOnly, view.staleOnly, view.hideOrphans],
  );

  // Finding 10: depend on the four edge booleans, not the whole `view`
  // object, so search keystrokes/selection do not recompute every edge.
  const { showExplicit, showLexical, showSemantic, showWeak } = view;
  const visibleEdgeList = useMemo(
    () =>
      payload === null
        ? []
        : visibleEdges({
            payload,
            visibleNodeIds: new Set(visibleNodeList.map((node) => node.id)),
            enabledEdgeTypes: {
              explicit: showExplicit,
              lexical: showLexical,
              semantic: showSemantic,
              weak: showWeak,
            },
          }),
    [payload, visibleNodeList, showExplicit, showLexical, showSemantic, showWeak],
  );

  // Finding 8: legend entries (non-ghost groups, alphabetical). Ghosts are
  // always grey, so they are not part of the colour-by-group legend.
  const groupColors = useMemo(
    () =>
      payload === null
        ? []
        : [...groupColorMap(payload.nodes.filter((node) => !node.ghost))]
            .map(([group, color]) => ({ group, color }))
            .sort((a, b) => a.group.localeCompare(b.group)),
    [payload],
  );

  const hasQuery = view.query.trim().length > 0;
  const matches = useMemo(
    () => searchNodes({ nodes: visibleNodeList, query: view.query }),
    [visibleNodeList, view.query],
  );
  // Full-text search (GET /api/search) over whole sections, merged into the
  // same result list. Results are keyed by query in the hook, so a stale
  // response for a previous query is ignored here as well.
  const fullTextSearch = useFullTextSearch({ query: view.query });
  const trimmedQuery = view.query.trim();
  const mergedFullText = useMemo(() => {
    if (fullTextSearch.kind !== "ready" || fullTextSearch.query !== trimmedQuery) {
      return [];
    }
    return dedupeFullTextResults({ localMatches: matches, results: fullTextSearch.results });
  }, [fullTextSearch, trimmedQuery, matches]);
  const fullTextError =
    fullTextSearch.kind === "error" && fullTextSearch.query === trimmedQuery
      ? fullTextSearch.message
      : null;
  const matchIds = useMemo(() => {
    const ids = new Set(matches.map((node) => node.id));
    for (const result of mergedFullText) {
      ids.add(result.id);
    }
    return ids;
  }, [matches, mergedFullText]);

  const selectedNode: GraphNode | null = useMemo(() => {
    if (payload === null || view.selectedId === null) {
      return null;
    }
    return payload.nodes.find((node) => node.id === view.selectedId) ?? null;
  }, [payload, view.selectedId]);

  const neighbours = useMemo(
    () =>
      payload === null || selectedNode === null
        ? []
        : neighboursOf({ payload, nodeId: selectedNode.id }),
    [payload, selectedNode],
  );

  // Read-only debug hook for automated tests: current graph positions.
  useEffect(() => {
    window.memoraDebug = {
      positions: () => {
        const out: Record<string, NodePosition> = {};
        for (const [id, position] of positionsRef.current) {
          out[id] = {
            x: position.x ?? 0,
            y: position.y ?? 0,
            z: position.z ?? 0,
          };
        }
        return out;
      },
      screenPositions: () => canvasDebugRef.current?.screenPositions() ?? {},
      mainClusterIds: () => canvasDebugRef.current?.mainClusterIds() ?? [],
    };
    return () => {
      delete window.memoraDebug;
    };
  }, []);

  // Ctrl/Cmd+K focuses search; Escape clears search and the selection.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        const input = searchInputRef.current;
        if (input !== null) {
          input.focus();
          input.select();
        }
        return;
      }
      if (event.key === "Escape") {
        dispatch({ type: "escape" });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const { addFiles } = uploads;
  // Drag-and-drop on the whole window: dropping files opens the upload
  // drawer with previews (nothing is saved until Save). The counter ref
  // tracks dragenter/dragleave pairs from child elements.
  useEffect(() => {
    const hasFiles = (event: DragEvent): boolean =>
      Array.from(event.dataTransfer?.types ?? []).includes("Files");
    const onDragEnter = (event: DragEvent): void => {
      if (!hasFiles(event)) {
        return;
      }
      event.preventDefault();
      dragCounterRef.current += 1;
      setDragActive(true);
    };
    const onDragOver = (event: DragEvent): void => {
      if (hasFiles(event)) {
        event.preventDefault();
      }
    };
    const onDragLeave = (event: DragEvent): void => {
      if (!hasFiles(event)) {
        return;
      }
      dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
      if (dragCounterRef.current === 0) {
        setDragActive(false);
      }
    };
    const onDrop = (event: DragEvent): void => {
      event.preventDefault();
      dragCounterRef.current = 0;
      setDragActive(false);
      const files = event.dataTransfer === null ? [] : Array.from(event.dataTransfer.files);
      if (files.length > 0) {
        setUploadOpen(true);
        addFiles(files);
      }
    };
    window.addEventListener("dragenter", onDragEnter);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragenter", onDragEnter);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, [addFiles]);

  const onChooseFiles = useCallback((): void => {
    fileInputRef.current?.click();
  }, []);

  const onFilesChosen = useCallback(
    (event: ChangeEvent<HTMLInputElement>): void => {
      const files = Array.from(event.target.files ?? []);
      // Reset so picking the same file again (e.g. after cancelling) fires.
      event.target.value = "";
      if (files.length > 0) {
        setUploadOpen(true);
        addFiles(files);
      }
    },
    [addFiles],
  );

  const onToggle = useCallback((key: ToggleKey) => {
    dispatch({ type: "toggle", key });
  }, []);
  const onQueryChange = useCallback((query: string) => {
    dispatch({ type: "set-query", query });
  }, []);
  const onSelectNode = useCallback((nodeId: string | null) => {
    dispatch({ type: "select", nodeId });
  }, []);
  const onSelectFromSearch = useCallback((nodeId: string) => {
    dispatch({ type: "select", nodeId });
    graphHandleRef.current?.focusNode(nodeId);
  }, []);
  const onClosePanel = useCallback(() => {
    dispatch({ type: "select", nodeId: null });
  }, []);

  const isLoading = polling.kind === "loading";
  const isEmpty = payload !== null && payload.nodes.length === 0;

  return (
    <div className="app">
      {payload !== null ? (
        <GraphCanvas
          ref={graphHandleRef}
          payload={payload}
          view={view}
          selectedId={view.selectedId}
          matchIds={matchIds}
          hasQuery={hasQuery}
          positionsRef={positionsRef}
          debugRef={canvasDebugRef}
          onSelectNode={onSelectNode}
          degrees={degrees}
          visibleNodeList={visibleNodeList}
          visibleEdgeList={visibleEdgeList}
        />
      ) : null}

      <header className="top-bar">
        <SearchBox
          query={view.query}
          matches={matches}
          fullTextResults={mergedFullText}
          fullTextError={fullTextError}
          inputRef={searchInputRef}
          onQueryChange={onQueryChange}
          onSelectMatch={onSelectFromSearch}
        />
        <div className="top-bar-actions">
          <button
            type="button"
            className="add-files-btn"
            data-testid="btn-add-files"
            aria-expanded={uploadOpen}
            aria-controls="upload-drawer"
            onClick={() => setUploadOpen((open) => !open)}
          >
            Add files
          </button>
          <button
            type="button"
            className="settings-btn"
            data-testid="btn-settings"
            aria-expanded={settingsOpen}
            aria-controls="settings-panel"
            onClick={() => setSettingsOpen((open) => !open)}
          >
            Settings
          </button>
        </div>
      </header>

      <input
        ref={fileInputRef}
        data-testid="upload-input"
        type="file"
        multiple
        accept=".txt,.md,.pdf,.docx"
        className="sr-only"
        aria-label="Choose files to upload"
        onChange={onFilesChosen}
      />

      {loadError !== null && payload !== null ? (
        <p className="banner banner--error" role="alert">
          Reconnecting failed ({loadError}); showing the last loaded graph.{" "}
          <button type="button" onClick={refresh}>
            Retry
          </button>
        </p>
      ) : null}

      {isLoading ? (
        <div className="status-overlay" role="status">
          <p>Loading graph…</p>
        </div>
      ) : payload === null ? (
        <div className="status-overlay" role="alert">
          <p>Couldn’t load the graph{loadError !== null ? `: ${loadError}` : ""}.</p>
          <p>Is the MEMORA graph server running?</p>
          <button type="button" onClick={refresh}>
            Retry
          </button>
        </div>
      ) : isEmpty ? (
        <div className="status-overlay" role="status" data-testid="graph-empty">
          <p>No notes or memories found yet.</p>
        </div>
      ) : null}

      {selectedNode !== null ? (
        <NodePanel
          node={selectedNode}
          neighbours={neighbours}
          onSelectNeighbour={onSelectNode}
          onClose={onClosePanel}
        />
      ) : null}

      <UploadDrawer
        open={uploadOpen}
        items={uploads.items}
        saved={uploads.saved}
        statusMessage={uploads.statusMessage}
        removeError={uploads.removeError}
        onClose={() => setUploadOpen(false)}
        onChooseFiles={onChooseFiles}
        onSaveItem={uploads.saveItem}
        onSaveAll={uploads.saveAll}
        onCancelItem={uploads.cancelItem}
        onCancelAll={uploads.cancelAll}
        onRemoveUpload={uploads.removeUpload}
        onRetryLoadSaved={uploads.loadSaved}
      />

      {dragActive ? (
        <div className="drop-overlay" data-testid="drop-overlay" role="status">
          <p className="drop-overlay-text">Drop files to preview them — nothing is saved yet.</p>
        </div>
      ) : null}

      <Controls
        view={view}
        counts={counts}
        settingsOpen={settingsOpen}
        groupColors={groupColors}
        visibleNodeCount={visibleNodeList.length}
        visibleEdgeCount={visibleEdgeList.length}
        onToggle={onToggle}
        onZoomIn={() => graphHandleRef.current?.zoomIn()}
        onZoomOut={() => graphHandleRef.current?.zoomOut()}
        onFit={() => graphHandleRef.current?.fit()}
      />
    </div>
  );
}
