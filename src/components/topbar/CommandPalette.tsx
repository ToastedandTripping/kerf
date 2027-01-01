import { useState, useEffect, useRef } from "react";
import { useFocusTrap } from "../../lib/hooks/useFocusTrap";
import { useStore } from "../../app/store";
import { fileOperations } from "../../lib/fileOps";
import {
  openQrCode,
  openGrblSettings,
  openSettings,
  openProjectNotes,
  openVariableText,
  openNesting,
  openImageTrace,
  openKeyboardShortcuts,
} from "../../app/App";
import { switchTool } from "../../lib/tools/toolHandler";
import { deleteSelection, duplicateSelection, flipSelection } from "../../lib/editCommands";
import { MIN_ZOOM, MAX_ZOOM } from "../../lib/constants";

const LIST_ID = "command-palette-list";
const optionId = (commandId: string) => `command-option-${commandId}`;

/** The Tools menu's own check, with the refusal in the status line as well as the console. */
function traceImage() {
  const s = useStore.getState();
  const selected = s.objects.filter((o) => s.selectedIds.includes(o.id));
  if (selected.length === 1 && selected[0].type === "image") {
    openImageTrace();
    return;
  }
  s.addConsoleLine("Select an image object to trace", "error");
  s.setStatusMessage("Select one picture first, then choose Trace Image.");
}

function zoomBy(factor: number) {
  const s = useStore.getState();
  s.setCamera({ zoom: Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, s.camera.zoom * factor)) });
}

interface Command {
  id: string;
  label: string;
  shortcut?: string;
  category: string;
  action: () => void;
}

function getCommands(): Command[] {
  const s = useStore.getState;
  return [
    // File
    {
      id: "file-new",
      label: "New Project",
      shortcut: "Ctrl+N",
      category: "File",
      action: () => fileOperations.newProject(),
    },
    {
      id: "file-open",
      label: "Open Project",
      shortcut: "Ctrl+O",
      category: "File",
      action: () => fileOperations.openProject(),
    },
    {
      id: "file-save",
      label: "Save",
      shortcut: "Ctrl+S",
      category: "File",
      action: () => fileOperations.saveProject(),
    },
    {
      id: "file-saveas",
      label: "Save As",
      shortcut: "Ctrl+Shift+S",
      category: "File",
      action: () => fileOperations.saveProjectAs(),
    },
    {
      id: "file-import-svg",
      label: "Import SVG",
      category: "File",
      action: () => fileOperations.importSvg(),
    },
    {
      id: "file-import-dxf",
      label: "Import DXF",
      category: "File",
      action: () => fileOperations.importDxf(),
    },
    {
      id: "file-import-image",
      label: "Import Image",
      category: "File",
      action: () => fileOperations.importImage(),
    },
    {
      id: "file-export-svg",
      label: "Export SVG",
      category: "File",
      action: () => fileOperations.exportSvg(),
    },
    {
      id: "file-export-gcode",
      label: "Save G-code",
      category: "File",
      action: () => fileOperations.exportGcode(),
    },

    // Edit
    {
      id: "edit-undo",
      label: "Undo",
      shortcut: "Ctrl+Z",
      category: "Edit",
      action: () => s().undo(),
    },
    {
      id: "edit-redo",
      label: "Redo",
      shortcut: "Ctrl+Shift+Z",
      category: "Edit",
      action: () => s().redo(),
    },
    {
      id: "edit-selectall",
      label: "Select All",
      shortcut: "Ctrl+A",
      category: "Edit",
      action: () =>
        s().setSelectedIds(
          s()
            .objects.filter((o) => o.visible && !o.locked)
            .map((o) => o.id)
        ),
    },
    {
      id: "edit-invert",
      label: "Invert Selection",
      shortcut: "Ctrl+Shift+I",
      category: "Edit",
      action: () => s().invertSelection(),
    },
    {
      id: "edit-duplicate",
      label: "Duplicate",
      shortcut: "Ctrl+D",
      category: "Edit",
      action: () => duplicateSelection(),
    },
    {
      id: "edit-delete",
      label: "Delete Selected",
      shortcut: "Del",
      category: "Edit",
      action: () => deleteSelection(),
    },
    {
      id: "edit-convert-path",
      label: "Convert to Path",
      shortcut: "Ctrl+Shift+C",
      category: "Edit",
      action: () => {
        const store = s();
        for (const id of store.selectedIds) {
          const obj = store.objects.find((o) => o.id === id);
          if (obj?.type === "text") {
            store.convertTextToPath(id);
          } else {
            store.convertToPath(id);
          }
        }
      },
    },

    // Tools
    {
      id: "tool-select",
      label: "Select Tool",
      shortcut: "V",
      category: "Tools",
      action: () => switchTool("select"),
    },
    {
      id: "tool-rect",
      label: "Rectangle Tool",
      shortcut: "R",
      category: "Tools",
      action: () => switchTool("rectangle"),
    },
    {
      id: "tool-ellipse",
      label: "Ellipse Tool",
      shortcut: "E",
      category: "Tools",
      action: () => switchTool("ellipse"),
    },
    {
      id: "tool-line",
      label: "Line Tool",
      shortcut: "L",
      category: "Tools",
      action: () => switchTool("line"),
    },
    {
      id: "tool-pen",
      label: "Pen Tool",
      shortcut: "P",
      category: "Tools",
      action: () => switchTool("pen"),
    },
    {
      id: "tool-text",
      label: "Text Tool",
      shortcut: "T",
      category: "Tools",
      action: () => switchTool("text"),
    },
    {
      id: "tool-node",
      label: "Node Edit Tool",
      shortcut: "N",
      category: "Tools",
      action: () => switchTool("node"),
    },
    {
      id: "tool-measure",
      label: "Measure Tool",
      shortcut: "M",
      category: "Tools",
      action: () => switchTool("measure"),
    },
    {
      id: "tool-pan",
      label: "Pan Tool",
      shortcut: "H",
      category: "Tools",
      action: () => switchTool("pan"),
    },

    // View
    {
      id: "view-grid",
      label: "Toggle Grid",
      shortcut: "G",
      category: "View",
      action: () => s().setGridVisible(!s().gridVisible),
    },
    {
      id: "view-snap",
      label: "Toggle Snap to Grid",
      shortcut: "S",
      category: "View",
      action: () => s().setSnapToGrid(!s().snapToGrid),
    },
    {
      id: "view-fit",
      label: "Zoom to Fit",
      shortcut: "Ctrl+0",
      category: "View",
      action: () => s().zoomToFitAll(),
    },
    {
      id: "view-frame",
      label: "Frame Selection",
      shortcut: "Ctrl+Shift+A",
      category: "View",
      action: () => s().zoomToFitSelection(),
    },
    {
      id: "view-zoom-in",
      label: "Zoom In",
      shortcut: "Ctrl++",
      category: "View",
      action: () => zoomBy(1.25),
    },
    {
      id: "view-zoom-out",
      label: "Zoom Out",
      shortcut: "Ctrl+-",
      category: "View",
      action: () => zoomBy(1 / 1.25),
    },

    // Arrange
    {
      id: "arr-group",
      label: "Group",
      shortcut: "Ctrl+G",
      category: "Arrange",
      action: () => s().groupSelected(),
    },
    {
      id: "arr-ungroup",
      label: "Ungroup",
      shortcut: "Ctrl+U",
      category: "Arrange",
      action: () => s().ungroupSelected(),
    },
    {
      id: "arr-align-left",
      label: "Align Left",
      category: "Arrange",
      action: () => s().alignObjects("left"),
    },
    {
      id: "arr-align-right",
      label: "Align Right",
      category: "Arrange",
      action: () => s().alignObjects("right"),
    },
    {
      id: "arr-align-top",
      label: "Align Top",
      category: "Arrange",
      action: () => s().alignObjects("top"),
    },
    {
      id: "arr-align-bottom",
      label: "Align Bottom",
      category: "Arrange",
      action: () => s().alignObjects("bottom"),
    },
    {
      id: "arr-align-hcenter",
      label: "Align H-Center",
      category: "Arrange",
      action: () => s().alignObjects("hcenter"),
    },
    {
      id: "arr-align-vcenter",
      label: "Align V-Center",
      category: "Arrange",
      action: () => s().alignObjects("vcenter"),
    },
    {
      id: "arr-dist-h",
      label: "Distribute Horizontal",
      category: "Arrange",
      action: () => s().distributeObjects("horizontal"),
    },
    {
      id: "arr-dist-v",
      label: "Distribute Vertical",
      category: "Arrange",
      action: () => s().distributeObjects("vertical"),
    },
    {
      id: "arr-flip-h",
      label: "Flip Horizontal",
      shortcut: "Ctrl+Shift+H",
      category: "Arrange",
      action: () => flipSelection("horizontal"),
    },
    {
      id: "arr-flip-v",
      label: "Flip Vertical",
      shortcut: "Ctrl+Shift+V",
      category: "Arrange",
      action: () => flipSelection("vertical"),
    },
    {
      id: "arr-rot90cw",
      label: "Rotate 90 CW",
      shortcut: "]",
      category: "Arrange",
      action: () => s().rotate90("cw"),
    },
    {
      id: "arr-rot90ccw",
      label: "Rotate 90 CCW",
      shortcut: "[",
      category: "Arrange",
      action: () => s().rotate90("ccw"),
    },
    {
      id: "arr-front",
      label: "Bring to Front",
      shortcut: "Ctrl+PgUp",
      category: "Arrange",
      action: () => {
        for (const id of s().selectedIds) s().moveObjectToFront(id);
      },
    },
    {
      id: "arr-back",
      label: "Send to Back",
      shortcut: "Ctrl+PgDn",
      category: "Arrange",
      action: () => {
        for (const id of [...s().selectedIds].reverse()) s().moveObjectToBack(id);
      },
    },
    {
      id: "arr-lock",
      label: "Lock Selected",
      category: "Arrange",
      action: () => {
        const store = s();
        store.withUndo("lock", () => {
          for (const id of store.selectedIds) store.updateObject(id, { locked: true });
          store.clearSelection();
        });
      },
    },

    // Boolean / Tools
    {
      id: "bool-union",
      label: "Boolean Union",
      category: "Tools",
      action: () => s().booleanUnion(),
    },
    {
      id: "bool-diff",
      label: "Boolean Difference",
      category: "Tools",
      action: () => s().booleanDifference(),
    },
    {
      id: "bool-intersect",
      label: "Boolean Intersection",
      category: "Tools",
      action: () => s().booleanIntersection(),
    },
    { id: "bool-xor", label: "Boolean XOR", category: "Tools", action: () => s().booleanXor() },
    {
      id: "tool-offset-out",
      label: "Offset Outward (+1mm)",
      category: "Tools",
      action: () => s().offsetPaths(1),
    },
    {
      id: "tool-offset-in",
      label: "Offset Inward (-1mm)",
      category: "Tools",
      action: () => s().offsetPaths(-1),
    },
    { id: "tool-trace", label: "Trace Image", category: "Tools", action: traceImage },
    {
      id: "tool-qrcode",
      label: "QR Code Generator",
      category: "Tools",
      action: () => openQrCode(),
    },
    {
      id: "tool-grbl",
      label: "Machine Settings",
      category: "Tools",
      action: () => openGrblSettings(),
    },
    { id: "tool-settings", label: "Preferences", category: "Tools", action: () => openSettings() },
    {
      id: "tool-notes",
      label: "Project Notes",
      category: "Tools",
      action: () => openProjectNotes(),
    },
    {
      id: "tool-variable-text",
      label: "Variable Text",
      category: "Tools",
      action: () => openVariableText(),
    },
    { id: "tool-auto-nest", label: "Auto-Nest", category: "Tools", action: () => openNesting() },

    // Help
    {
      id: "help-shortcuts",
      label: "Keyboard Shortcuts",
      category: "Help",
      action: () => openKeyboardShortcuts(),
    },
  ];
}

export function CommandPalette() {
  // Open state lives in the store's openDialogs, like every other dialog.
  const open = useStore((s) => s.openDialogs.has("commandPalette"));
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // Set by the keyboard, so the list follows the highlight. A hover never scrolls it.
  const follow = useRef(false);

  // Listen for Ctrl+K / Cmd+K
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        useStore.getState().openDialog("commandPalette");
        setQuery("");
        setSelectedIndex(0);
      }
      if (e.key === "Escape" && useStore.getState().openDialogs.has("commandPalette")) {
        // Consumed: keep it from the global shortcut handler (see ShortcutOverlay).
        e.stopImmediatePropagation();
        useStore.getState().closeDialog("commandPalette");
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  // Focus input when opened
  useEffect(() => {
    if (open) {
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  }, [open]);

  useEffect(() => {
    if (!follow.current) return;
    follow.current = false;
    const active = listRef.current?.querySelector('[aria-selected="true"]');
    active?.scrollIntoView?.({ block: "nearest" });
  }, [selectedIndex, query]);

  // Every aria-modal root contains focus (F7 made Tab inert behind modals).
  const trapRef = useRef<HTMLDivElement>(null);
  useFocusTrap(trapRef, open);

  if (!open) return null;

  const commands = getCommands();
  const filtered =
    query.length === 0
      ? commands
      : commands.filter((c) => {
          const q = query.toLowerCase();
          return c.label.toLowerCase().includes(q) || c.category.toLowerCase().includes(q);
        });

  const activeCommand = filtered[selectedIndex];

  const handleSelect = (cmd: Command) => {
    useStore.getState().closeDialog("commandPalette");
    cmd.action();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      follow.current = true;
      setSelectedIndex((i) => Math.min(i + 1, filtered.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      follow.current = true;
      setSelectedIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (filtered[selectedIndex]) handleSelect(filtered[selectedIndex]);
    }
  };

  return (
    <>
      {/* Backdrop */}
      <div
        onClick={() => useStore.getState().closeDialog("commandPalette")}
        style={{
          position: "fixed",
          inset: 0,
          background: "rgba(0,0,0,0.5)",
          zIndex: 9999,
        }}
      />
      {/* Palette */}
      <div
        ref={trapRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="command-palette-title"
        style={{
          position: "fixed",
          top: "20%",
          left: "50%",
          transform: "translateX(-50%)",
          width: "480px",
          maxHeight: "400px",
          background: "var(--bg-panel)",
          border: "1px solid var(--border)",
          borderRadius: "var(--radius-lg)",
          boxShadow: "var(--shadow-modal)",
          zIndex: 10000,
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        {/* Search input */}
        <div style={{ padding: "12px 16px", borderBottom: "1px solid var(--border)" }}>
          <span
            id="command-palette-title"
            className="sr-only"
            style={{
              position: "absolute",
              width: "1px",
              height: "1px",
              overflow: "hidden",
              clip: "rect(0,0,0,0)",
            }}
          >
            Command Palette
          </span>
          <input
            ref={inputRef}
            value={query}
            role="combobox"
            aria-label="Commands"
            aria-expanded="true"
            aria-controls={LIST_ID}
            aria-autocomplete="list"
            aria-activedescendant={activeCommand ? optionId(activeCommand.id) : undefined}
            onChange={(e) => {
              follow.current = true;
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            onKeyDown={handleKeyDown}
            placeholder="Search commands..."
            style={{
              width: "100%",
              background: "none",
              border: "none",
              color: "var(--text-primary)",
              fontSize: "14px",
            }}
          />
        </div>

        {/* Results */}
        <div style={{ overflow: "auto", maxHeight: "320px" }}>
          {filtered.length === 0 && (
            <div
              style={{
                padding: "16px",
                color: "var(--text-muted)",
                textAlign: "center",
                fontSize: "13px",
              }}
            >
              No matching commands
            </div>
          )}
          <div ref={listRef} id={LIST_ID} role="listbox" aria-label="Commands">
            {filtered.map((cmd, i) => (
              <div
                key={cmd.id}
                id={optionId(cmd.id)}
                role="option"
                aria-selected={i === selectedIndex}
                onClick={() => handleSelect(cmd)}
                // Not on enter: a list scrolled by the arrows moves rows under a still pointer.
                onMouseMove={() => {
                  follow.current = false;
                  setSelectedIndex(i);
                }}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "8px 16px",
                  cursor: "pointer",
                  background: i === selectedIndex ? "var(--bg-hover)" : "transparent",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                  <span
                    style={{
                      fontSize: "9px",
                      color: "var(--text-muted)",
                      minWidth: "48px",
                      textTransform: "uppercase",
                      letterSpacing: "0.3px",
                    }}
                  >
                    {cmd.category}
                  </span>
                  <span style={{ fontSize: "13px", color: "var(--text-primary)" }}>
                    {cmd.label}
                  </span>
                </div>
                {cmd.shortcut && (
                  <span
                    style={{
                      fontSize: "11px",
                      color: "var(--text-muted)",
                      background: "var(--bg-input)",
                      padding: "2px 6px",
                      borderRadius: "3px",
                      fontFamily: "var(--font-mono)",
                    }}
                  >
                    {cmd.shortcut}
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </>
  );
}
