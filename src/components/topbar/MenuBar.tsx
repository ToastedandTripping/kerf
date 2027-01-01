import { useState, useRef, useCallback, useEffect } from "react";
import { createPortal } from "react-dom";
import { useStore } from "../../app/store";
import { fileOperations } from "../../lib/fileOps";
import { getRecentFiles, clearRecentFiles } from "../../lib/recentFiles";
import { MIN_ZOOM, MAX_ZOOM } from "../../lib/constants";
import {
  copySelection,
  cutSelection,
  deleteSelection,
  pasteClipboard,
  duplicateSelection,
  flipSelection,
} from "../../lib/editCommands";
import { OnboardingOverlay } from "../panels/OnboardingOverlay";
import {
  openMaterialTest,
  openImageTrace,
  openQrCode,
  openVariableText,
  openNesting,
  openGrblSettings,
  openSettings,
  openProjectNotes,
  openKeyboardShortcuts,
} from "../../app/App";

function buildRecentFilesItems(): MenuItem[] {
  const recent = getRecentFiles();
  if (recent.length === 0) return [];
  const items: MenuItem[] = [{ type: "separator" }];
  for (const path of recent.slice(0, 5)) {
    const name = path.split("/").pop() || path;
    items.push({ label: name, action: () => fileOperations.openRecentFile(path) });
  }
  if (recent.length > 0) {
    items.push({ label: "Clear Recent", action: clearRecentFiles });
  }
  return items;
}

const MENU_COUNT = 6; // File, Edit, View, Arrange, Tools, Help
const HELP_MENU = MENU_COUNT - 1;
const GUIDE_REFUSAL = "Disconnect the laser first, then open the Welcome Guide.";
const TRACE_REFUSAL = "Select one picture first, then choose Trace Image.";

/**
 * Open the command palette by its own key. The palette clears the last search when it
 * hears the key, not when it opens, so opening it through the store would bring back
 * old words with Enter ready to run them.
 */
function pressFindKey() {
  document.body.dispatchEvent(
    new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true })
  );
}

export function MenuBar() {
  const projectName = useStore((s) => s.projectName);
  const isDirty = useStore((s) => s.isDirty);
  const machineConnected = useStore((s) => s.machineConnected);
  const [guideOpen, setGuideOpen] = useState(false);

  // Refs for each top-level menu trigger so Arrow keys can move focus between them
  const triggerRefs = useRef<Array<HTMLButtonElement | null>>(
    Array.from({ length: MENU_COUNT }, () => null)
  );
  const [openIndex, setOpenIndex] = useState<number | null>(null);

  const focusTrigger = useCallback((index: number) => {
    const el = triggerRefs.current[index];
    if (el) el.focus();
  }, []);

  const closeGuide = useCallback(() => {
    setGuideOpen(false);
    focusTrigger(HELP_MENU);
  }, [focusTrigger]);

  // The guide covers STOP, and Kerf can connect by itself behind it. Close it for
  // good then, so it does not come back at the next disconnect.
  useEffect(() => {
    if (!guideOpen) return;
    return useStore.subscribe((s) => {
      if (s.machineConnected) closeGuide();
    });
  }, [guideOpen, closeGuide]);

  const handleMenubarKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const focused = triggerRefs.current.findIndex((el) => el === document.activeElement);
      if (focused === -1) return;
      if (e.key === "ArrowRight") {
        e.preventDefault();
        const next = (focused + 1) % MENU_COUNT;
        focusTrigger(next);
        if (openIndex !== null) setOpenIndex(next);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        const prev = (focused - 1 + MENU_COUNT) % MENU_COUNT;
        focusTrigger(prev);
        if (openIndex !== null) setOpenIndex(prev);
      }
    },
    [openIndex, focusTrigger]
  );

  // A press anywhere but on the open menu or its title closes it. Capture, so nothing
  // under the pointer can keep the press to itself.
  useEffect(() => {
    if (openIndex === null) return;
    function closeOnOutsidePress(e: PointerEvent) {
      const menu = triggerRefs.current[openIndex!]?.parentElement;
      if (!menu?.contains(e.target as Node)) setOpenIndex(null);
    }
    document.addEventListener("pointerdown", closeOnOutsidePress, true);
    return () => document.removeEventListener("pointerdown", closeOnOutsidePress, true);
  }, [openIndex]);

  const makeMenuProps = (index: number) => ({
    triggerRef: (el: HTMLButtonElement | null) => {
      triggerRefs.current[index] = el;
    },
    isOpen: openIndex === index,
    onOpen: () => setOpenIndex(index),
    onClose: () => setOpenIndex(null),
    // The row holding focus goes with the menu, so focus returns to the title.
    onEscape: () => {
      setOpenIndex(null);
      focusTrigger(index);
    },
    otherIsOpen: openIndex !== null && openIndex !== index,
    // The late close after the pointer leaves must not shut a menu opened since.
    onPointerGone: () => setOpenIndex((open) => (open === index ? null : open)),
  });

  return (
    <div
      role="menubar"
      aria-label="Application menu"
      onKeyDown={handleMenubarKeyDown}
      style={
        {
          height: "var(--menubar-height)",
          display: "flex",
          alignItems: "center",
          background: "var(--bg-panel)",
          borderBottom: "1px solid var(--border)",
          padding: "0 12px",
          gap: "2px",
          WebkitAppRegion: "drag",
        } as React.CSSProperties
      }
    >
      <span
        style={{
          fontWeight: 600,
          fontSize: "13px",
          color: "var(--accent-warm)",
          marginRight: "16px",
          letterSpacing: "0.5px",
        }}
      >
        KERF
      </span>
      <MenuButton
        label="File"
        {...makeMenuProps(0)}
        items={[
          { label: "New", shortcut: "Ctrl+N", action: fileOperations.newProject },
          { label: "Open...", shortcut: "Ctrl+O", action: fileOperations.openProject },
          { label: "Open Unsaved Copy...", action: fileOperations.openUnsavedCopy },
          ...buildRecentFilesItems(),
          { type: "separator" },
          { label: "Save", shortcut: "Ctrl+S", action: fileOperations.saveProject },
          { label: "Save As...", shortcut: "Ctrl+Shift+S", action: fileOperations.saveProjectAs },
          { type: "separator" },
          { label: "Import SVG...", action: fileOperations.importSvg },
          { label: "Import DXF...", action: fileOperations.importDxf },
          { label: "Import Image...", action: fileOperations.importImage },
          { type: "separator" },
          { label: "Export SVG...", action: fileOperations.exportSvg },
          { label: "Save G-code...", action: fileOperations.exportGcode },
        ]}
      />
      <MenuButton
        label="Edit"
        {...makeMenuProps(1)}
        items={[
          { label: "Undo", shortcut: "Ctrl+Z", action: () => useStore.getState().undo() },
          { label: "Redo", shortcut: "Ctrl+Shift+Z", action: () => useStore.getState().redo() },
          { type: "separator" },
          { label: "Cut", shortcut: "Ctrl+X", needs: 1, action: cutSelection },
          { label: "Copy", shortcut: "Ctrl+C", needs: 1, action: copySelection },
          { label: "Paste", shortcut: "Ctrl+V", action: () => pasteClipboard(false) },
          { label: "Paste in Place", shortcut: "Alt+V", action: () => pasteClipboard(true) },
          {
            label: "Duplicate",
            shortcut: "Ctrl+D",
            needs: 1,
            action: duplicateSelection,
          },
          { type: "separator" },
          {
            label: "Select All",
            shortcut: "Ctrl+A",
            action: () => {
              const s = useStore.getState();
              s.setSelectedIds(s.objects.filter((o) => o.visible && !o.locked).map((o) => o.id));
            },
          },
          {
            label: "Invert Selection",
            shortcut: "Ctrl+Shift+I",
            action: () => useStore.getState().invertSelection(),
          },
          {
            label: "Select All in Layer",
            action: () => {
              const s = useStore.getState();
              s.selectByLayer(s.activeLayerIndex);
            },
          },
          { type: "separator" },
          {
            label: "Convert to Path",
            shortcut: "Ctrl+Shift+C",
            needs: 1,
            action: () => {
              const s = useStore.getState();
              for (const id of s.selectedIds) {
                const obj = s.objects.find((o) => o.id === id);
                if (obj?.type === "text") {
                  s.convertTextToPath(id);
                } else {
                  s.convertToPath(id);
                }
              }
            },
          },
          { type: "separator" },
          {
            label: "Delete",
            shortcut: "Del",
            needs: 1,
            action: deleteSelection,
          },
        ]}
      />
      <MenuButton
        label="View"
        {...makeMenuProps(2)}
        items={[
          {
            label: "Toggle Grid",
            shortcut: "G",
            action: () => {
              const s = useStore.getState();
              s.setGridVisible(!s.gridVisible);
            },
          },
          {
            label: "Toggle Snap",
            shortcut: "S",
            action: () => {
              const s = useStore.getState();
              s.setSnapToGrid(!s.snapToGrid);
            },
          },
          { type: "separator" },
          {
            label: "Zoom to Fit",
            shortcut: "Ctrl+0",
            action: () => useStore.getState().zoomToFitAll(),
          },
          {
            label: "Frame Selection",
            shortcut: "Ctrl+Shift+A",
            needs: 1,
            action: () => useStore.getState().zoomToFitSelection(),
          },
          {
            label: "Zoom In",
            shortcut: "Ctrl++",
            action: () => {
              const s = useStore.getState();
              s.setCamera({ zoom: Math.min(MAX_ZOOM, s.camera.zoom * 1.25) });
            },
          },
          {
            label: "Zoom Out",
            shortcut: "Ctrl+-",
            action: () => {
              const s = useStore.getState();
              s.setCamera({ zoom: Math.max(MIN_ZOOM, s.camera.zoom / 1.25) });
            },
          },
        ]}
      />
      <MenuButton
        label="Arrange"
        {...makeMenuProps(3)}
        items={[
          {
            label: "Group",
            shortcut: "Ctrl+G",
            needs: 2,
            action: () => useStore.getState().groupSelected(),
          },
          {
            label: "Ungroup",
            shortcut: "Ctrl+U",
            needs: "group",
            action: () => useStore.getState().ungroupSelected(),
          },
          { type: "separator" },
          {
            label: "Rotate 90 CW",
            shortcut: "]",
            needs: 1,
            action: () => useStore.getState().rotate90("cw"),
          },
          {
            label: "Rotate 90 CCW",
            shortcut: "[",
            needs: 1,
            action: () => useStore.getState().rotate90("ccw"),
          },
          { type: "separator" },
          {
            label: "Align Left",
            shortcut: "Ctrl+Shift+Left",
            needs: 2,
            action: () => useStore.getState().alignObjects("left"),
          },
          {
            label: "Align Right",
            shortcut: "Ctrl+Shift+Right",
            needs: 2,
            action: () => useStore.getState().alignObjects("right"),
          },
          {
            label: "Align Top",
            shortcut: "Ctrl+Shift+Up",
            needs: 2,
            action: () => useStore.getState().alignObjects("top"),
          },
          {
            label: "Align Bottom",
            shortcut: "Ctrl+Shift+Down",
            needs: 2,
            action: () => useStore.getState().alignObjects("bottom"),
          },
          {
            label: "Align H-Center",
            needs: 2,
            action: () => useStore.getState().alignObjects("hcenter"),
          },
          {
            label: "Align V-Center",
            needs: 2,
            action: () => useStore.getState().alignObjects("vcenter"),
          },
          { type: "separator" },
          {
            label: "Distribute H",
            needs: 3,
            action: () => useStore.getState().distributeObjects("horizontal"),
          },
          {
            label: "Distribute V",
            needs: 3,
            action: () => useStore.getState().distributeObjects("vertical"),
          },
          { type: "separator" },
          {
            label: "Flip Horizontal",
            shortcut: "Ctrl+Shift+H",
            needs: 1,
            action: () => flipSelection("horizontal"),
          },
          {
            label: "Flip Vertical",
            shortcut: "Ctrl+Shift+V",
            needs: 1,
            action: () => flipSelection("vertical"),
          },
          { type: "separator" },
          {
            label: "Bring Forward",
            shortcut: "PgUp",
            needs: 1,
            action: () => useStore.getState().moveSelectionInOrder("forward"),
          },
          {
            label: "Send Backward",
            shortcut: "PgDn",
            needs: 1,
            action: () => useStore.getState().moveSelectionInOrder("backward"),
          },
          {
            label: "Bring to Front",
            shortcut: "Ctrl+PgUp",
            needs: 1,
            action: () => {
              const s = useStore.getState();
              for (const id of s.selectedIds) s.moveObjectToFront(id);
            },
          },
          {
            label: "Send to Back",
            shortcut: "Ctrl+PgDn",
            needs: 1,
            action: () => {
              const s = useStore.getState();
              for (const id of [...s.selectedIds].reverse()) s.moveObjectToBack(id);
            },
          },
          { type: "separator" },
          {
            label: "Grid Array (3x3, 5mm)",
            needs: 1,
            action: () => useStore.getState().gridArray(3, 3, 5, 5),
          },
          {
            label: "Circular Array (6)",
            needs: 1,
            action: () => {
              const s = useStore.getState();
              if (s.selectedIds.length === 0) return;
              const obj = s.objects.find((o) => o.id === s.selectedIds[0]);
              if (!obj) return;
              const r = Math.max(obj.transform.width, obj.transform.height) * 1.5;
              s.circularArray(6, r, 0);
            },
          },
          { type: "separator" },
          {
            label: "Lock Selected",
            needs: 1,
            action: () => {
              const s = useStore.getState();
              s.withUndo("lock", () => {
                for (const id of s.selectedIds) s.updateObject(id, { locked: true });
                s.clearSelection();
              });
            },
          },
          {
            label: "Unlock All",
            action: () => {
              const s = useStore.getState();
              s.withUndo("unlock", () => {
                for (const obj of s.objects) {
                  if (obj.locked) s.updateObject(obj.id, { locked: false });
                }
              });
            },
          },
        ]}
      />
      <MenuButton
        label="Tools"
        {...makeMenuProps(4)}
        items={[
          { label: "Boolean Union", needs: 2, action: () => useStore.getState().booleanUnion() },
          {
            label: "Boolean Difference",
            needs: 2,
            action: () => useStore.getState().booleanDifference(),
          },
          {
            label: "Boolean Intersection",
            needs: 2,
            action: () => useStore.getState().booleanIntersection(),
          },
          { label: "Boolean XOR", needs: 2, action: () => useStore.getState().booleanXor() },
          { type: "separator" },
          {
            label: "Offset Outward (+1mm)",
            needs: 1,
            action: () => useStore.getState().offsetPaths(1),
          },
          {
            label: "Offset Inward (-1mm)",
            needs: 1,
            action: () => useStore.getState().offsetPaths(-1),
          },
          { type: "separator" },
          { label: "Material Test Grid...", action: () => openMaterialTest() },
          { type: "separator" },
          {
            label: "Trace Image...",
            action: () => {
              const s = useStore.getState();
              const selected = s.objects.filter((o) => s.selectedIds.includes(o.id));
              if (selected.length === 1 && selected[0].type === "image") {
                openImageTrace();
              } else {
                s.addConsoleLine("Select an image object to trace", "error");
                s.setStatusMessage(TRACE_REFUSAL);
              }
            },
          },
          { label: "QR Code Generator...", action: () => openQrCode() },
          { type: "separator" },
          { label: "Variable Text...", action: () => openVariableText() },
          { label: "Auto-Nest...", action: () => openNesting() },
          { type: "separator" },
          { label: "Machine Settings...", action: () => openGrblSettings() },
          { label: "Preferences...", action: () => openSettings() },
          { label: "Project Notes...", action: () => openProjectNotes() },
        ]}
      />
      <MenuButton
        label="Help"
        {...makeMenuProps(5)}
        items={[
          {
            label: "Keyboard Shortcuts",
            shortcut: "?",
            action: () => openKeyboardShortcuts(),
          },
          { label: "Find a Command...", shortcut: "Ctrl+K", action: pressFindKey },
          { type: "separator" },
          {
            label: "Welcome Guide",
            action: () => {
              const store = useStore.getState();
              if (store.machineConnected) {
                store.setStatusMessage(GUIDE_REFUSAL);
                store.addConsoleLine(GUIDE_REFUSAL, "warning");
                return;
              }
              setGuideOpen(true);
            },
          },
        ]}
      />

      <div style={{ flex: 1 }} />
      <span style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
        {projectName}
        {isDirty ? " *" : ""}
      </span>
      {guideOpen &&
        !machineConnected &&
        createPortal(<OnboardingOverlay onClose={closeGuide} />, document.body)}
    </div>
  );
}

interface MenuItem {
  label?: string;
  shortcut?: string;
  /** How many shapes, or that a group, must be selected before this row can do anything. */
  needs?: number | "group";
  action?: () => void;
  type?: "separator";
}

const selectWords = (needs: MenuItem["needs"] = 1) =>
  needs === "group" ? "Select a group" : needs === 1 ? "Select a shape" : `Select ${needs} shapes`;

interface MenuButtonProps {
  label: string;
  items: MenuItem[];
  triggerRef: (el: HTMLButtonElement | null) => void;
  isOpen: boolean;
  onOpen: () => void;
  onClose: () => void;
  /** Escape on a row: closes, and gives focus back to the title. */
  onEscape: () => void;
  /** Another menu of the bar is open, so entering this one switches to it. */
  otherIsOpen: boolean;
  onPointerGone: () => void;
}

function MenuButton({
  label,
  items,
  triggerRef,
  isOpen,
  onOpen,
  onClose,
  onEscape,
  otherIsOpen,
  onPointerGone,
}: MenuButtonProps) {
  const selectedCount = useStore((s) => s.selectedIds.length);
  const groupSelected = useStore((s) =>
    s.selectedIds.some((id) => s.objectsById.get(id)?.type === "group")
  );
  const tooFew = ({ needs = 0 }: MenuItem) =>
    needs === "group" ? !groupSelected : selectedCount < needs;
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Opened by the pointer moving in: the click that follows must not shut it again.
  const openedByHover = useRef(false);

  function handleEnter() {
    cancelClose();
    if (!otherIsOpen) return;
    openedByHover.current = true;
    onOpen();
  }
  function handleClick() {
    if (isOpen && !openedByHover.current) onClose();
    else onOpen();
    openedByHover.current = false;
  }
  function scheduleClose() {
    openedByHover.current = false;
    closeTimer.current = setTimeout(onPointerGone, 100);
  }
  function cancelClose() {
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  }

  function handleTriggerKeyDown(e: React.KeyboardEvent<HTMLButtonElement>) {
    if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown") {
      e.preventDefault();
      onOpen();
    } else if (e.key === "Escape") {
      onClose();
    }
    // ArrowLeft/Right are handled by the menubar container
  }

  return (
    <div style={{ position: "relative" }} onMouseEnter={handleEnter} onMouseLeave={scheduleClose}>
      <button
        ref={triggerRef}
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={isOpen}
        style={
          {
            background: isOpen ? "var(--bg-hover)" : "none",
            border: "none",
            color: "var(--text-secondary)",
            padding: "4px 10px",
            borderRadius: "var(--radius-sm)",
            cursor: "pointer",
            fontSize: "13px",
            WebkitAppRegion: "no-drag",
          } as React.CSSProperties
        }
        onMouseEnter={(e) => {
          if (!isOpen) e.currentTarget.style.background = "var(--bg-hover)";
        }}
        onMouseLeave={(e) => {
          if (!isOpen) e.currentTarget.style.background = "none";
        }}
        onClick={handleClick}
        onKeyDown={handleTriggerKeyDown}
      >
        {label}
      </button>
      {isOpen && (
        <div
          role="menu"
          aria-label={label}
          style={{
            position: "absolute",
            top: "100%",
            left: 0,
            background: "var(--bg-panel)",
            border: "1px solid var(--border)",
            borderRadius: "var(--radius-md)",
            boxShadow: "var(--shadow-panel)",
            minWidth: "200px",
            // A long menu scrolls in a short window, so its last rows stay reachable.
            maxHeight: "calc(100vh - 44px)",
            overflowY: "auto",
            padding: "4px 0",
            zIndex: 1000,
          }}
        >
          {items.map((item, i) =>
            item.type === "separator" ? (
              <div
                key={i}
                role="separator"
                style={{
                  height: "1px",
                  background: "var(--border)",
                  margin: "4px 0",
                }}
              />
            ) : (
              <button
                key={i}
                role="menuitem"
                aria-disabled={tooFew(item) || undefined}
                style={{
                  display: "flex",
                  width: "100%",
                  justifyContent: "space-between",
                  alignItems: "center",
                  background: "none",
                  border: "none",
                  color: tooFew(item) ? "var(--text-disabled)" : "var(--text-primary)",
                  padding: "5px 12px",
                  // One line each, all starting at the left, so the column can be scanned.
                  whiteSpace: "nowrap",
                  textAlign: "left",
                  cursor: tooFew(item) ? "default" : "pointer",
                  fontSize: "13px",
                  // Inside the row: the scrolling box would clip a ring drawn outside it.
                  outlineOffset: "-2px",
                }}
                onMouseEnter={(e) => {
                  if (!tooFew(item)) e.currentTarget.style.background = "var(--bg-hover)";
                }}
                onMouseLeave={(e) => (e.currentTarget.style.background = "none")}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.stopPropagation();
                    onEscape();
                  }
                }}
                onClick={() => {
                  // The menu stays open, so the reason on the row can be read.
                  if (tooFew(item)) return;
                  item.action?.();
                  onClose();
                }}
              >
                {/* Only a long recent file name reaches the limit. */}
                <span style={{ maxWidth: "320px", overflow: "hidden", textOverflow: "ellipsis" }}>
                  {item.label}
                </span>
                {(tooFew(item) || item.shortcut) && (
                  <span
                    style={{ color: "var(--text-muted)", fontSize: "11px", marginLeft: "24px" }}
                  >
                    {tooFew(item) ? selectWords(item.needs) : item.shortcut}
                  </span>
                )}
              </button>
            )
          )}
        </div>
      )}
    </div>
  );
}
