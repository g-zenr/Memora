import type { EdgeType } from "../domain/types.js";

export type ToggleKey =
  | "explicit"
  | "lexical"
  | "semantic"
  | "weak"
  | "ghosts"
  | "arrows"
  | "3d"
  | "motion"
  | "orphans"
  | "stale"
  | "hide-orphans";

export const TOGGLE_KEYS: readonly ToggleKey[] = [
  "explicit",
  "lexical",
  "semantic",
  "weak",
  "ghosts",
  "arrows",
  "3d",
  "motion",
  "orphans",
  "stale",
  "hide-orphans",
];

/**
 * All view options plus the current selection live in this one state object,
 * owned by a single useReducer in App (see docs/GRAPH_APP.md).
 */
export type ViewState = {
  showExplicit: boolean;
  showLexical: boolean;
  showSemantic: boolean;
  showWeak: boolean;
  showGhosts: boolean;
  showArrows: boolean;
  is3D: boolean;
  /** When true nodes keep moving and the 3D camera auto-rotates. */
  motion: boolean;
  orphansOnly: boolean;
  staleOnly: boolean;
  hideOrphans: boolean;
  query: string;
  selectedId: string | null;
};

export type ViewAction =
  | { type: "toggle"; key: ToggleKey }
  | { type: "set-query"; query: string }
  | { type: "select"; nodeId: string | null }
  | { type: "escape" };

export const initialViewState: ViewState = {
  showExplicit: true,
  showLexical: true,
  showSemantic: true,
  showWeak: false,
  showGhosts: true,
  showArrows: false,
  // Light first: the default view is the 2D canvas. 3D (three.js) is an
  // opt-in toggle, lazy-loaded only when the user chooses it.
  is3D: false,
  motion: true,
  orphansOnly: false,
  staleOnly: false,
  hideOrphans: false,
  query: "",
  selectedId: null,
};

/**
 * Initial state honouring the OS reduced-motion preference (finding 2):
 * with `prefers-reduced-motion` the app starts with motion off. The view is
 * 2D either way now (see initialViewState). App supplies the media result.
 */
export function createInitialViewState(prefersReducedMotion: boolean): ViewState {
  if (!prefersReducedMotion) {
    return initialViewState;
  }
  return { ...initialViewState, is3D: false, motion: false };
}

export function viewReducer(state: ViewState, action: ViewAction): ViewState {
  switch (action.type) {
    case "toggle":
      switch (action.key) {
        case "explicit":
          return { ...state, showExplicit: !state.showExplicit };
        case "lexical":
          return { ...state, showLexical: !state.showLexical };
        case "semantic":
          return { ...state, showSemantic: !state.showSemantic };
        case "weak":
          return { ...state, showWeak: !state.showWeak };
        case "ghosts":
          return { ...state, showGhosts: !state.showGhosts };
        case "arrows":
          return { ...state, showArrows: !state.showArrows };
        case "3d":
          return { ...state, is3D: !state.is3D };
        case "motion":
          return { ...state, motion: !state.motion };
        case "orphans": {
          // "Only orphans" and "hide orphans" are contradictory together
          // (finding 7): turning one on clears the other.
          const orphansOnly = !state.orphansOnly;
          return { ...state, orphansOnly, hideOrphans: orphansOnly ? false : state.hideOrphans };
        }
        case "stale":
          return { ...state, staleOnly: !state.staleOnly };
        case "hide-orphans": {
          const hideOrphans = !state.hideOrphans;
          return { ...state, hideOrphans, orphansOnly: hideOrphans ? false : state.orphansOnly };
        }
        default: {
          const _exhaustive: never = action.key;
          return _exhaustive;
        }
      }
    case "set-query":
      return { ...state, query: action.query };
    case "select":
      return { ...state, selectedId: action.nodeId };
    case "escape":
      return { ...state, query: "", selectedId: null };
    default: {
      const _exhaustive: never = action;
      return _exhaustive;
    }
  }
}

/** Edge-type visibility lookup derived from the toggle state. */
export function enabledEdgeTypes(state: ViewState): Record<EdgeType, boolean> {
  return {
    explicit: state.showExplicit,
    lexical: state.showLexical,
    semantic: state.showSemantic,
    weak: state.showWeak,
  };
}

export function isTogglePressed(state: ViewState, key: ToggleKey): boolean {
  switch (key) {
    case "explicit":
      return state.showExplicit;
    case "lexical":
      return state.showLexical;
    case "semantic":
      return state.showSemantic;
    case "weak":
      return state.showWeak;
    case "ghosts":
      return state.showGhosts;
    case "arrows":
      return state.showArrows;
    case "3d":
      return state.is3D;
    case "motion":
      return state.motion;
    case "orphans":
      return state.orphansOnly;
    case "stale":
      return state.staleOnly;
    case "hide-orphans":
      return state.hideOrphans;
    default: {
      const _exhaustive: never = key;
      return _exhaustive;
    }
  }
}
