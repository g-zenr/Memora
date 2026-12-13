import type { MutableRefObject } from "react";
import type { FullTextSearchResult, GraphNode } from "../domain/types.js";

export type SearchBoxProps = {
  query: string;
  matches: readonly GraphNode[];
  /**
   * Full-text (GET /api/search) results merged after the local snippet
   * matches. The caller de-duplicates by node id, so each node appears once.
   */
  fullTextResults?: readonly FullTextSearchResult[];
  /** Shown inside the results list when the full-text request failed. */
  fullTextError?: string | null;
  inputRef: MutableRefObject<HTMLInputElement | null>;
  onQueryChange: (query: string) => void;
  onSelectMatch: (nodeId: string) => void;
};

/** Cap rendered result buttons; the total stays visible in `match-count` (finding 3). */
export const MAX_SEARCH_RESULTS = 50;

/**
 * Search input (Ctrl+K focuses it, handled in App), the live match count and
 * one button per match. The results container is always in the DOM so tests
 * can read it before a query is typed; it is empty until then. Full-text
 * results show their server excerpt as text under the section title.
 */
export function SearchBox({
  query,
  matches,
  fullTextResults = [],
  fullTextError = null,
  inputRef,
  onQueryChange,
  onSelectMatch,
}: SearchBoxProps) {
  const hasQuery = query.trim().length > 0;
  const total = matches.length + fullTextResults.length;
  const shownMatches = matches.slice(0, MAX_SEARCH_RESULTS);
  const shownFullText = fullTextResults.slice(0, MAX_SEARCH_RESULTS - shownMatches.length);
  const hiddenCount = total - shownMatches.length - shownFullText.length;
  return (
    <div className="search-box">
      <label htmlFor="memora-search" className="sr-only">
        Search notes
      </label>
      <input
        id="memora-search"
        ref={inputRef}
        data-testid="search-input"
        type="search"
        value={query}
        placeholder="Search notes…  (Ctrl K)"
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => onQueryChange(event.target.value)}
      />
      <span className="match-count" aria-live="polite">
        <span data-testid="match-count">{hasQuery ? total : 0}</span>
        {hasQuery ? " found" : ""}
      </span>
      <div
        data-testid="search-results"
        className={hasQuery ? "search-results" : "search-results search-results--hidden"}
        aria-label="Search results"
      >
        {hasQuery ? (
          <>
            {shownMatches.map((node) => (
              <button
                key={node.id}
                type="button"
                className="search-result"
                onClick={() => onSelectMatch(node.id)}
              >
                {node.title}
              </button>
            ))}
            {shownFullText.map((result) => (
              <button
                key={result.id}
                type="button"
                className="search-result"
                data-testid="search-result-fulltext"
                onClick={() => onSelectMatch(result.id)}
              >
                <span className="search-result-title">{result.title}</span>
                <span className="search-result-excerpt">{result.excerpt}</span>
              </button>
            ))}
            {fullTextError !== null ? (
              <p className="search-results-error" data-testid="search-error" role="status">
                Full-text search unavailable: {fullTextError}
              </p>
            ) : null}
            {hiddenCount > 0 ? (
              <p className="search-results-more">+{hiddenCount} more — refine your query</p>
            ) : null}
          </>
        ) : null}
      </div>
    </div>
  );
}
