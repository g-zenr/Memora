import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { PendingUpload, SavedUploadsState } from "../hooks/useUploads.js";
import { UploadDrawer } from "./UploadDrawer.js";
import type { UploadDrawerProps } from "./UploadDrawer.js";

const SCRIPT_LINE = "<script>window.__memoraXss=1337</script> safe text";

function readyItem(
  overrides: Partial<Extract<PendingUpload, { kind: "ready" }>> = {},
): PendingUpload {
  return {
    kind: "ready",
    clientId: "upload-1",
    filename: "notes.md",
    size: 1234,
    preview: {
      token: "tok-1",
      filename: "notes.md",
      size: 1234,
      sha256: "b".repeat(64),
      section_count: 3,
      duplicate: false,
      duplicate_id: null,
      preview_lines: ["# Top title", SCRIPT_LINE],
    },
    saving: false,
    saveError: null,
    ...overrides,
  };
}

function savedReady(): SavedUploadsState {
  return {
    kind: "ready",
    uploads: [
      {
        id: "a".repeat(32),
        filename: "saved one.md",
        size: 2048,
        sha256: "b".repeat(64),
        created_at: "2026-12-13T10:20:30Z",
        section_count: 2,
      },
    ],
  };
}

function baseProps(overrides: Partial<UploadDrawerProps> = {}): UploadDrawerProps {
  return {
    open: true,
    items: [],
    saved: { kind: "ready", uploads: [] },
    statusMessage: null,
    removeError: null,
    onClose: vi.fn(),
    onChooseFiles: vi.fn(),
    onSaveItem: vi.fn(),
    onSaveAll: vi.fn(),
    onCancelItem: vi.fn(),
    onCancelAll: vi.fn(),
    onRemoveUpload: vi.fn(),
    onRetryLoadSaved: vi.fn(),
    ...overrides,
  };
}

describe("UploadDrawer", () => {
  it("renders nothing when closed", () => {
    render(<UploadDrawer {...baseProps({ open: false })} />);
    expect(screen.queryByTestId("upload-drawer")).toBeNull();
  });

  it("shows per-file preview text (name, size, sections, lines) as text, never markup", () => {
    render(<UploadDrawer {...baseProps({ items: [readyItem()] })} />);
    expect(screen.getByTestId("upload-filename").textContent).toBe("notes.md");
    expect(screen.getByTestId("upload-size").textContent).toBe("1.2 KB");
    expect(screen.getByTestId("upload-sections").textContent).toBe("3 sections");
    const lines = screen.getByTestId("upload-preview-lines");
    expect(lines.textContent).toContain("# Top title");
    expect(lines.textContent).toContain(SCRIPT_LINE);
    expect(lines.querySelector("script")).toBeNull();
    expect(document.querySelector("script")).toBeNull();
  });

  it("shows a clear duplicate notice for a duplicate preview", () => {
    const item = readyItem({
      preview: {
        token: "tok-2",
        filename: "dupe.md",
        size: 10,
        sha256: "c".repeat(64),
        section_count: 1,
        duplicate: true,
        duplicate_id: "d".repeat(32),
        preview_lines: ["already here"],
      },
    });
    render(<UploadDrawer {...baseProps({ items: [item] })} />);
    expect(screen.getByTestId("upload-duplicate").textContent).toContain("Duplicate");
  });

  it("shows per-file errors for failed previews and failed saves", () => {
    const failed: PendingUpload = {
      kind: "failed",
      clientId: "upload-2",
      filename: "bad.png",
      size: 42,
      message: "unsupported file type: .png",
    };
    const saveErrorItem = readyItem({ clientId: "upload-3", saveError: "token expired" });
    render(<UploadDrawer {...baseProps({ items: [failed, saveErrorItem] })} />);
    const errors = screen.getAllByTestId("upload-error");
    expect(errors).toHaveLength(2);
    expect(errors[0]?.textContent).toContain("unsupported file type");
    expect(errors[1]?.textContent).toContain("token expired");
  });

  it("Save and Cancel call back with the item id; Save all and Cancel-all work", () => {
    const onSaveItem = vi.fn();
    const onCancelItem = vi.fn();
    const onSaveAll = vi.fn();
    const onCancelAll = vi.fn();
    render(
      <UploadDrawer
        {...baseProps({
          items: [readyItem()],
          onSaveItem,
          onCancelItem,
          onSaveAll,
          onCancelAll,
        })}
      />,
    );
    fireEvent.click(screen.getByTestId("btn-save-upload"));
    expect(onSaveItem).toHaveBeenCalledWith("upload-1");
    fireEvent.click(screen.getByTestId("btn-cancel-upload"));
    expect(onCancelItem).toHaveBeenCalledWith("upload-1");
    fireEvent.click(screen.getByTestId("btn-save-all-uploads"));
    expect(onSaveAll).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("btn-cancel-uploads"));
    expect(onCancelAll).toHaveBeenCalledTimes(1);
  });

  it("lists saved uploads and requires confirmation before Remove", () => {
    const onRemoveUpload = vi.fn();
    render(<UploadDrawer {...baseProps({ saved: savedReady(), onRemoveUpload })} />);
    expect(screen.getByTestId("saved-upload-filename").textContent).toBe("saved one.md");
    expect(onRemoveUpload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("btn-remove-upload"));
    expect(screen.getByTestId("upload-remove-confirm").textContent).toContain(
      "Remove saved one.md?",
    );
    expect(onRemoveUpload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("btn-confirm-remove-upload"));
    expect(onRemoveUpload).toHaveBeenCalledWith("a".repeat(32));
  });

  it("keeping a saved upload cancels the confirmation without removing", () => {
    const onRemoveUpload = vi.fn();
    render(<UploadDrawer {...baseProps({ saved: savedReady(), onRemoveUpload })} />);
    fireEvent.click(screen.getByTestId("btn-remove-upload"));
    fireEvent.click(screen.getByTestId("btn-cancel-remove-upload"));
    expect(onRemoveUpload).not.toHaveBeenCalled();
    expect(screen.queryByTestId("upload-remove-confirm")).toBeNull();
  });

  it("shows loading, empty and error states for the saved list", () => {
    const onRetryLoadSaved = vi.fn();
    const { rerender } = render(<UploadDrawer {...baseProps({ saved: { kind: "loading" } })} />);
    expect(screen.getByTestId("upload-drawer").textContent).toContain("Loading saved uploads");
    rerender(<UploadDrawer {...baseProps({ saved: { kind: "ready", uploads: [] } })} />);
    expect(screen.getByTestId("saved-uploads-empty").textContent).toContain("No saved uploads");
    rerender(
      <UploadDrawer
        {...baseProps({
          saved: { kind: "error", message: "boom" },
          onRetryLoadSaved,
        })}
      />,
    );
    expect(screen.getByTestId("saved-uploads-error").textContent).toContain("boom");
    fireEvent.click(screen.getByTestId("btn-retry-saved-uploads"));
    expect(onRetryLoadSaved).toHaveBeenCalledTimes(1);
  });

  it("focuses the drawer heading on open and restores focus on close", () => {
    const onClose = vi.fn();
    const { rerender } = render(<button type="button">Add files</button>);
    const opener = screen.getByRole("button", { name: "Add files" });
    opener.focus();
    rerender(
      <>
        <button type="button">Add files</button>
        <UploadDrawer {...baseProps({ onClose })} />
      </>,
    );
    const heading = screen.getByTestId("upload-drawer-title");
    expect(document.activeElement).toBe(heading);
    fireEvent.click(screen.getByRole("button", { name: "Close upload drawer" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(opener);
  });
});
