import { useCallback, useEffect, useRef, useState } from "react";
import type { PendingUpload, SavedUploadsState } from "../hooks/useUploads.js";

export type UploadDrawerProps = {
  open: boolean;
  items: readonly PendingUpload[];
  saved: SavedUploadsState;
  statusMessage: string | null;
  removeError: { id: string; message: string } | null;
  onClose: () => void;
  onChooseFiles: () => void;
  onSaveItem: (clientId: string) => void;
  onSaveAll: () => void;
  onCancelItem: (clientId: string) => void;
  onCancelAll: () => void;
  onRemoveUpload: (id: string) => void;
  onRetryLoadSaved: () => void;
};

/** Human-readable byte size; used for both previews and saved entries. */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = units[0] ?? "KB";
  for (let index = 1; index < units.length && value >= 1024; index += 1) {
    value /= 1024;
    unit = units[index] ?? unit;
  }
  return `${value.toFixed(1)} ${unit}`;
}

function sectionLabel(count: number): string {
  return count === 1 ? "1 section" : `${count} sections`;
}

/**
 * Side drawer for adding files: per-file previews (name, size, section count,
 * first extracted lines — all rendered as text children), per-file Save and
 * Cancel, and the list of saved uploads with a confirm-first Remove.
 * Opening moves focus to the heading; Escape (capture phase, so it does not
 * also clear the graph search/selection) and the close button close it and
 * restore focus to the invoking control.
 */
export function UploadDrawer({
  open,
  items,
  saved,
  statusMessage,
  removeError,
  onClose,
  onChooseFiles,
  onSaveItem,
  onSaveAll,
  onCancelItem,
  onCancelAll,
  onRemoveUpload,
  onRetryLoadSaved,
}: UploadDrawerProps) {
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const restoreFocusRef = useRef<Element | null>(null);
  const wasOpenRef = useRef(false);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);

  const restoreFocus = useCallback((): void => {
    const target = restoreFocusRef.current;
    if (target instanceof HTMLElement && target.isConnected && target !== document.body) {
      target.focus();
    }
  }, []);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      restoreFocusRef.current = document.activeElement;
      headingRef.current?.focus();
    }
    wasOpenRef.current = open;
  }, [open]);

  const handleClose = useCallback((): void => {
    restoreFocus();
    onClose();
  }, [onClose, restoreFocus]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        handleClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, handleClose]);

  // A confirmed removal disappears from the saved list; drop a stale confirm.
  useEffect(() => {
    if (
      confirmRemoveId !== null &&
      saved.kind === "ready" &&
      !saved.uploads.some((upload) => upload.id === confirmRemoveId)
    ) {
      setConfirmRemoveId(null);
    }
  }, [confirmRemoveId, saved]);

  if (!open) {
    return null;
  }

  const readyCount = items.filter((item) => item.kind === "ready" && !item.saving).length;

  return (
    <aside
      data-testid="upload-drawer"
      id="upload-drawer"
      className="upload-drawer"
      aria-label="Upload files"
    >
      <button
        type="button"
        className="upload-drawer-close"
        aria-label="Close upload drawer"
        onClick={handleClose}
      >
        ×
      </button>
      <h2 data-testid="upload-drawer-title" tabIndex={-1} ref={headingRef} className="upload-title">
        Add files
      </h2>
      <p className="upload-hint">
        Supported: .txt, .md, .pdf and .docx (up to 20 MB each). Files are previewed first — nothing
        is saved until you choose Save. You can also drop files anywhere on this window.
      </p>
      <button
        type="button"
        className="btn-primary"
        data-testid="btn-choose-files"
        onClick={onChooseFiles}
      >
        Choose files…
      </button>

      {statusMessage !== null ? (
        <p className="upload-status" data-testid="upload-status" role="status">
          {statusMessage}
        </p>
      ) : null}

      {items.length > 0 ? (
        <section aria-label="Files to save">
          <h3 className="upload-section-heading">To save</h3>
          <ul className="upload-items" data-testid="upload-items">
            {items.map((item) => (
              <li key={item.clientId} className="upload-item" data-testid="upload-item">
                <p className="upload-filename" data-testid="upload-filename">
                  {item.filename}
                </p>
                {item.kind === "previewing" ? (
                  <p className="upload-meta" role="status">
                    {formatFileSize(item.size)} · Reading preview…
                  </p>
                ) : null}
                {item.kind === "failed" ? (
                  <>
                    <p className="upload-meta">{formatFileSize(item.size)}</p>
                    <p className="upload-error" data-testid="upload-error" role="alert">
                      {item.message}
                    </p>
                    <div className="upload-item-actions">
                      <button
                        type="button"
                        data-testid="btn-cancel-upload"
                        onClick={() => onCancelItem(item.clientId)}
                      >
                        Cancel
                      </button>
                    </div>
                  </>
                ) : null}
                {item.kind === "ready" ? (
                  <>
                    <p className="upload-meta">
                      <span data-testid="upload-size">{formatFileSize(item.preview.size)}</span>
                      {" · "}
                      <span data-testid="upload-sections">
                        {sectionLabel(item.preview.section_count)}
                      </span>
                    </p>
                    {item.preview.duplicate ? (
                      <p className="upload-duplicate" data-testid="upload-duplicate" role="status">
                        Duplicate — this file is already saved and will not be stored again.
                      </p>
                    ) : null}
                    <pre className="upload-preview-lines" data-testid="upload-preview-lines">
                      {item.preview.preview_lines.join("\n")}
                    </pre>
                    {item.saveError !== null ? (
                      <p className="upload-error" data-testid="upload-error" role="alert">
                        {item.saveError}
                      </p>
                    ) : null}
                    <div className="upload-item-actions">
                      <button
                        type="button"
                        className="btn-primary"
                        data-testid="btn-save-upload"
                        disabled={item.saving}
                        onClick={() => onSaveItem(item.clientId)}
                      >
                        {item.saving ? "Saving…" : "Save"}
                      </button>
                      <button
                        type="button"
                        data-testid="btn-cancel-upload"
                        disabled={item.saving}
                        onClick={() => onCancelItem(item.clientId)}
                      >
                        Cancel
                      </button>
                    </div>
                  </>
                ) : null}
              </li>
            ))}
          </ul>
          <div className="upload-footer-actions">
            <button
              type="button"
              className="btn-primary"
              data-testid="btn-save-all-uploads"
              disabled={readyCount === 0}
              onClick={onSaveAll}
            >
              Save all
            </button>
            <button type="button" data-testid="btn-cancel-uploads" onClick={onCancelAll}>
              Cancel
            </button>
          </div>
        </section>
      ) : null}

      <section aria-label="Saved uploads">
        <h3 className="upload-section-heading">Saved uploads</h3>
        {saved.kind === "loading" ? (
          <p className="upload-meta" role="status">
            Loading saved uploads…
          </p>
        ) : saved.kind === "error" ? (
          <>
            <p className="upload-error" data-testid="saved-uploads-error" role="alert">
              Couldn’t load saved uploads: {saved.message}
            </p>
            <button type="button" data-testid="btn-retry-saved-uploads" onClick={onRetryLoadSaved}>
              Retry
            </button>
          </>
        ) : saved.uploads.length === 0 ? (
          <p className="upload-meta" data-testid="saved-uploads-empty">
            No saved uploads yet.
          </p>
        ) : (
          <ul className="saved-uploads" data-testid="saved-uploads-list">
            {saved.uploads.map((upload) => (
              <li key={upload.id} className="saved-upload-item" data-testid="saved-upload-item">
                <p className="upload-filename" data-testid="saved-upload-filename">
                  {upload.filename}
                </p>
                <p className="upload-meta">
                  {formatFileSize(upload.size)} · {sectionLabel(upload.section_count)} ·{" "}
                  <span data-testid="saved-upload-date">{upload.created_at}</span>
                </p>
                {removeError !== null && removeError.id === upload.id ? (
                  <p className="upload-error" data-testid="upload-remove-error" role="alert">
                    {removeError.message}
                  </p>
                ) : null}
                {confirmRemoveId === upload.id ? (
                  <p className="upload-remove-confirm" data-testid="upload-remove-confirm">
                    <span>Remove {upload.filename}?</span>{" "}
                    <button
                      type="button"
                      className="btn-danger"
                      data-testid="btn-confirm-remove-upload"
                      onClick={() => {
                        setConfirmRemoveId(null);
                        onRemoveUpload(upload.id);
                      }}
                    >
                      Remove
                    </button>{" "}
                    <button
                      type="button"
                      data-testid="btn-cancel-remove-upload"
                      onClick={() => setConfirmRemoveId(null)}
                    >
                      Keep
                    </button>
                  </p>
                ) : (
                  <button
                    type="button"
                    data-testid="btn-remove-upload"
                    aria-label={`Remove ${upload.filename}`}
                    onClick={() => setConfirmRemoveId(upload.id)}
                  >
                    Remove
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </aside>
  );
}
