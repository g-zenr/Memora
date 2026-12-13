import { useCallback, useEffect, useRef, useState } from "react";
import { deleteUpload, listUploads, previewUpload, saveUpload } from "../api/uploadApi.js";
import type { SavedUpload, UploadPreview } from "../domain/types.js";

/**
 * Pending uploads move previewing -> ready (or failed) -> saved. The union
 * makes the impossible states (e.g. a token-less ready item) unrepresentable.
 */
export type PendingUpload =
  | { kind: "previewing"; clientId: string; filename: string; size: number }
  | {
      kind: "ready";
      clientId: string;
      filename: string;
      size: number;
      preview: UploadPreview;
      saving: boolean;
      saveError: string | null;
    }
  | { kind: "failed"; clientId: string; filename: string; size: number; message: string };

export type SavedUploadsState =
  | { kind: "loading" }
  | { kind: "ready"; uploads: SavedUpload[] }
  | { kind: "error"; message: string };

export type UseUploadsResult = {
  items: readonly PendingUpload[];
  saved: SavedUploadsState;
  statusMessage: string | null;
  /** Remove error keyed by upload id, shown next to that saved entry. */
  removeError: { id: string; message: string } | null;
  addFiles: (files: readonly File[]) => void;
  saveItem: (clientId: string) => void;
  saveAll: () => void;
  cancelItem: (clientId: string) => void;
  cancelAll: () => void;
  loadSaved: () => void;
  removeUpload: (id: string) => void;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown error";
}

export function useUploads({
  active,
  onSaved,
}: {
  /** When true (drawer open) the saved list is (re)loaded. */
  active: boolean;
  /** Called after a successful save/remove so the graph can refresh. */
  onSaved: () => void;
}): UseUploadsResult {
  const [items, setItems] = useState<PendingUpload[]>([]);
  const [saved, setSaved] = useState<SavedUploadsState>({ kind: "loading" });
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<{ id: string; message: string } | null>(null);
  const nextIdRef = useRef(0);
  const cancelledRef = useRef<Set<string>>(new Set());
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const loadSaved = useCallback((): void => {
    void (async (): Promise<void> => {
      try {
        const uploads = await listUploads();
        setSaved({ kind: "ready", uploads });
      } catch (error: unknown) {
        setSaved({ kind: "error", message: errorMessage(error) });
      }
    })();
  }, []);

  useEffect(() => {
    if (active) {
      loadSaved();
    }
  }, [active, loadSaved]);

  const addFiles = useCallback((files: readonly File[]): void => {
    if (files.length === 0) {
      return;
    }
    setStatusMessage(null);
    const created: PendingUpload[] = files.map((file) => {
      nextIdRef.current += 1;
      return {
        kind: "previewing",
        clientId: `upload-${nextIdRef.current}`,
        filename: file.name,
        size: file.size,
      };
    });
    setItems((previous) => [...previous, ...created]);
    created.forEach((item, index) => {
      const file = files[index];
      if (file === undefined) {
        return;
      }
      void (async (): Promise<void> => {
        try {
          const preview = await previewUpload({ file });
          if (cancelledRef.current.has(item.clientId)) {
            return;
          }
          setItems((previous) =>
            previous.map((entry) =>
              entry.clientId === item.clientId
                ? {
                    kind: "ready",
                    clientId: item.clientId,
                    filename: preview.filename,
                    size: preview.size,
                    preview,
                    saving: false,
                    saveError: null,
                  }
                : entry,
            ),
          );
        } catch (error: unknown) {
          if (cancelledRef.current.has(item.clientId)) {
            return;
          }
          setItems((previous) =>
            previous.map((entry) =>
              entry.clientId === item.clientId
                ? {
                    kind: "failed",
                    clientId: item.clientId,
                    filename: item.filename,
                    size: item.size,
                    message: errorMessage(error),
                  }
                : entry,
            ),
          );
        }
      })();
    });
  }, []);

  const cancelItem = useCallback((clientId: string): void => {
    cancelledRef.current.add(clientId);
    setItems((previous) => previous.filter((entry) => entry.clientId !== clientId));
  }, []);

  const cancelAll = useCallback((): void => {
    for (const entry of itemsRef.current) {
      cancelledRef.current.add(entry.clientId);
    }
    setItems([]);
  }, []);

  const saveReady = useCallback(
    async (item: Extract<PendingUpload, { kind: "ready" }>): Promise<boolean> => {
      setItems((previous) =>
        previous.map((entry) =>
          entry.clientId === item.clientId && entry.kind === "ready"
            ? { ...entry, saving: true, saveError: null }
            : entry,
        ),
      );
      try {
        const result = await saveUpload({ token: item.preview.token });
        setItems((previous) => previous.filter((entry) => entry.clientId !== item.clientId));
        setStatusMessage(
          result.duplicate
            ? `${result.filename} is already saved (duplicate) — not stored again.`
            : `Saved ${result.filename}.`,
        );
        loadSaved();
        onSavedRef.current();
        return true;
      } catch (error: unknown) {
        setItems((previous) =>
          previous.map((entry) =>
            entry.clientId === item.clientId && entry.kind === "ready"
              ? { ...entry, saving: false, saveError: errorMessage(error) }
              : entry,
          ),
        );
        return false;
      }
    },
    [loadSaved],
  );

  const saveItem = useCallback(
    (clientId: string): void => {
      const item = itemsRef.current.find((entry) => entry.clientId === clientId);
      if (item !== undefined && item.kind === "ready" && !item.saving) {
        void saveReady(item);
      }
    },
    [saveReady],
  );

  const saveAll = useCallback((): void => {
    void (async (): Promise<void> => {
      // Snapshot the ready items (in arrival order) and save them one by
      // one so a failure on one file leaves the others' errors isolated.
      const snapshot = itemsRef.current.filter(
        (entry): entry is Extract<PendingUpload, { kind: "ready" }> =>
          entry.kind === "ready" && !entry.saving,
      );
      for (const item of snapshot) {
        await saveReady(item);
      }
    })();
  }, [saveReady]);

  const removeUpload = useCallback(
    (id: string): void => {
      setRemoveError(null);
      void (async (): Promise<void> => {
        try {
          await deleteUpload({ id });
          setStatusMessage("Upload removed.");
          loadSaved();
          onSavedRef.current();
        } catch (error: unknown) {
          setRemoveError({ id, message: errorMessage(error) });
        }
      })();
    },
    [loadSaved],
  );

  return {
    items,
    saved,
    statusMessage,
    removeError,
    addFiles,
    saveItem,
    saveAll,
    cancelItem,
    cancelAll,
    loadSaved,
    removeUpload,
  };
}
