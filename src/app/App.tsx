import { Component, useState, useCallback, useEffect, useRef } from "react";
import { useFocusTrap } from "../lib/hooks/useFocusTrap";
import type { ReactNode, ErrorInfo } from "react";
import type { DesignObject } from "./types";
import { MenuBar } from "../components/topbar/MenuBar";
import { CloseQuestion } from "../components/topbar/CloseQuestion";
import { Toolbar } from "../components/toolbar/Toolbar";
import { Viewport } from "../components/viewport/Viewport";
import { LayerPanel } from "../components/panels/LayerPanel";
import { MaterialLibrary } from "../components/panels/MaterialLibrary";
import { PropertiesPanel } from "../components/panels/PropertiesPanel";
import { MachinePanel } from "../components/panels/MachinePanel";
import { ActiveLayerStrip } from "../components/panels/ActiveLayerStrip";
import { JobActionBar } from "../components/panels/JobActionBar";
import { CollapsibleSection } from "../components/panels/CollapsibleSection";
import { StatusBar } from "../components/bottom/StatusBar";
import { Console } from "../components/bottom/Console";
import { JobPreview } from "../components/bottom/JobPreview";
import { Rulers } from "../components/viewport/Rulers";
import { CommandPalette } from "../components/topbar/CommandPalette";
import { GrblSettingsDialog } from "../components/panels/GrblSettingsDialog";
import { SettingsDialog } from "../components/panels/SettingsDialog";
import { ProjectNotesDialog } from "../components/panels/ProjectNotesDialog";
import { QrCodeDialog } from "../components/panels/QrCodeDialog";
import { ImageTraceDialog } from "../components/panels/ImageTraceDialog";
import { MaterialTestDialog } from "../components/panels/MaterialTestDialog";
import { SvgImportDialog } from "../components/panels/SvgImportDialog";
import { ImageImportDialog } from "../components/panels/ImageImportDialog";
import { ShortcutOverlay } from "../components/panels/ShortcutOverlay";
import { DitherPreviewDialog } from "../components/panels/DitherPreviewDialog";
import { PdfImportDialog } from "../components/panels/PdfImportDialog";
import { VariableTextDialog } from "../components/panels/VariableTextDialog";
import { NestingDialog } from "../components/panels/NestingDialog";
import { useKeyboardShortcuts } from "../lib/shortcuts";
import { handleFileDrop } from "../lib/fileDrop";
import { installCloseGuard } from "../lib/closeGuard";
import { loadProjectWithMigrations, parseAndValidateProject } from "../lib/fileOps";
import {
  startAutoSave,
  checkRecoveryFile,
  claimRecoveryFile,
  clearRecoveryFile,
} from "../lib/autoSave";
import { OnboardingOverlay, shouldShowOnboarding } from "../components/panels/OnboardingOverlay";
import { useStore } from "./store";
import { generateId } from "./store/storeTypes";

class ViewportErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Viewport crashed:", error, info);
  }
  render() {
    if (this.state.error) {
      return (
        <div
          style={{
            flex: 1,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: "var(--bg-panel)",
            color: "var(--text-secondary)",
            flexDirection: "column",
            gap: "12px",
          }}
        >
          <div style={{ fontSize: "14px" }}>Canvas failed to render</div>
          <div
            style={{
              fontSize: "11px",
              color: "var(--text-muted)",
              maxWidth: "300px",
              textAlign: "center",
            }}
          >
            {this.state.error.message}
          </div>
          <button
            onClick={() => this.setState({ error: null })}
            style={{
              padding: "6px 16px",
              fontSize: "12px",
              background: "var(--accent, #4a90e2)",
              border: "none",
              borderRadius: "4px",
              color: "#fff",
              cursor: "pointer",
            }}
          >
            Retry
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

// Dialog helpers — open dialogs via Zustand store
export function openGrblSettings() {
  useStore.getState().openDialog("grbl");
}
export function openSettings() {
  useStore.getState().openDialog("settings");
}
export function openProjectNotes() {
  useStore.getState().openDialog("notes");
}
export function openQrCode() {
  useStore.getState().openDialog("qr");
}
export function openImageTrace() {
  useStore.getState().openDialog("trace");
}
export function openMaterialTest() {
  useStore.getState().openDialog("materialTest");
}
export function openVariableText() {
  useStore.getState().openDialog("variableText");
}
export function openNesting() {
  useStore.getState().openDialog("nesting");
}
export function openKeyboardShortcuts() {
  useStore.getState().openDialog("shortcuts");
}
export function openSvgImport(svgContent: string) {
  const s = useStore.getState();
  s.setDialogData({ svgContent });
  s.openDialog("svgImport");
}
export function openImageImport(
  data: string,
  name: string,
  width: number,
  height: number,
  widthMm?: number,
  heightMm?: number,
  detectedDpi?: number
) {
  const s = useStore.getState();
  s.setDialogData({
    pendingImage: { data, name, width, height, widthMm, heightMm, detectedDpi },
  });
  s.openDialog("imageImport");
}
export function openDitherPreview(objectId: string) {
  const s = useStore.getState();
  s.setDialogData({ ditherPreviewObjectId: objectId });
  s.openDialog("ditherPreview");
}
export function openPdfImport(data: ArrayBuffer, name: string) {
  const s = useStore.getState();
  s.setDialogData({ pendingPdf: { data, name } });
  s.openDialog("pdfImport");
}
export function importPdfVectors(objects: DesignObject[]) {
  const s = useStore.getState();
  s.closeDialog("pdfImport");
  s.setDialogData({ pendingPdf: null });
  s.withUndo("pdf-import", () => objects.forEach((obj) => s.addObject(obj)));
}

/** Trailing "(N)" for the Properties section header when several objects are
 *  selected. Same derivation as the panel: selected ids that name a live object.
 *  Selectors return stable store references; the count is derived outside. */
function PropertiesSelectionCount() {
  const selectedIds = useStore((s) => s.selectedIds);
  const objects = useStore((s) => s.objects);
  const count = objects.filter((o) => selectedIds.includes(o.id)).length;
  return count > 1 ? <>({count})</> : null;
}

export default function App() {
  useKeyboardShortcuts();
  const openDialogs = useStore((s) => s.openDialogs);
  const dialogData = useStore((s) => s.dialogData);
  const closeDialog = useStore((s) => s.closeDialog);
  const setDialogData = useStore((s) => s.setDialogData);
  const [recoveryOffer, setRecoveryOffer] = useState<{ timestamp: number } | null>(null);
  // Every aria-modal root contains focus (F7 made Tab inert behind modals).
  const trapRef = useRef<HTMLDivElement>(null);
  // Initial focus on Restore: Discard deletes the recovery file for good.
  const restoreRef = useRef<HTMLButtonElement>(null);
  useFocusTrap(trapRef, !!recoveryOffer, restoreRef);
  const [showOnboarding, setShowOnboarding] = useState(shouldShowOnboarding);
  // B5: MaterialLibrary and PropertiesPanel collapsed by default so LayerPanel
  // (the primary working surface) gets more room. State is local — no Zustand
  // selector, no new object/array return, no Error-185 risk.
  const [materialLibraryOpen, setMaterialLibraryOpen] = useState(false);
  const [propertiesPanelOpen, setPropertiesPanelOpen] = useState(false);

  // Never taken down: a crash of this tree must not lose the guard's word.
  useEffect(installCloseGuard, []);

  useEffect(() => {
    startAutoSave(60000);
    checkRecoveryFile()
      .then((result) => {
        if (result) setRecoveryOffer({ timestamp: result.timestamp });
      })
      .catch(console.error);
  }, []);

  const [dragOver, setDragOver] = useState(false);

  const onDragOver = useCallback((e: React.DragEvent) => {
    // Only intercept drags that carry OS files. Internal element/text drags
    // (layer-row reorder, slider grabs, accidental text selection drags) do NOT
    // expose "Files" in dataTransfer.types, so we let them pass through
    // unmolested so their own handlers keep working.
    if (!Array.from(e.dataTransfer.types).includes("Files")) return;
    e.preventDefault();
    e.stopPropagation();
    setDragOver(true);
  }, []);

  const onDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.currentTarget === e.target || !e.currentTarget.contains(e.relatedTarget as Node)) {
      setDragOver(false);
    }
  }, []);

  const onDrop = useCallback((e: React.DragEvent) => {
    // Same file-only guard as onDragOver — internal drops must fall through.
    if (!Array.from(e.dataTransfer.types).includes("Files")) return;
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    handleFileDrop(e.dataTransfer.files);
  }, []);

  return (
    <div
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100vh",
        width: "100vw",
        background: "var(--bg-app)",
        position: "relative",
      }}
    >
      {dragOver && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            zIndex: 99999,
            background: "rgba(74, 144, 226, 0.08)",
            border: "2px dashed rgba(74, 144, 226, 0.5)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            pointerEvents: "none",
          }}
        >
          <div
            style={{
              padding: "16px 32px",
              borderRadius: "8px",
              background: "rgba(0, 0, 0, 0.7)",
              color: "#fff",
              fontSize: "14px",
              fontWeight: 500,
            }}
          >
            Drop to import
          </div>
        </div>
      )}
      <MenuBar />
      <CloseQuestion />
      <div style={{ display: "flex", flex: 1, overflow: "hidden" }}>
        <Toolbar />
        <div
          style={{
            flex: 1,
            position: "relative",
            overflow: "hidden",
            display: "flex",
            flexDirection: "column",
          }}
        >
          <div style={{ flex: 1, position: "relative", overflow: "hidden" }}>
            <ViewportErrorBoundary>
              <Viewport />
            </ViewportErrorBoundary>
            <Rulers />
            <JobPreview />
          </div>
          <Console />
        </div>
        {/* Right sidebar — 3-region flex column */}
        <div
          style={{
            width: "var(--panel-width)",
            display: "flex",
            flexDirection: "column",
            borderLeft: "1px solid var(--border)",
            background: "var(--bg-panel)",
            overflow: "hidden",
          }}
        >
          {/* Region 1 — Pinned top: active layer quick controls */}
          <ActiveLayerStrip />

          {/* Region 2 — Scrollable middle: panels in workflow order */}
          <div style={{ flex: 1, overflow: "auto", overflowX: "hidden", minHeight: 0 }}>
            <LayerPanel />
            <MachinePanel />
            <CollapsibleSection
              title="Materials"
              open={materialLibraryOpen}
              onToggle={() => setMaterialLibraryOpen((v) => !v)}
              keepMounted
            >
              <MaterialLibrary shown={materialLibraryOpen} />
            </CollapsibleSection>
            <CollapsibleSection
              title="Properties"
              meta={<PropertiesSelectionCount />}
              open={propertiesPanelOpen}
              onToggle={() => setPropertiesPanelOpen((v) => !v)}
            >
              <PropertiesPanel />
            </CollapsibleSection>
          </div>

          {/* Region 3 — Pinned bottom: job action buttons always visible */}
          <JobActionBar />
        </div>
      </div>
      <StatusBar />
      <CommandPalette />
      <GrblSettingsDialog open={openDialogs.has("grbl")} onClose={() => closeDialog("grbl")} />
      <SettingsDialog open={openDialogs.has("settings")} onClose={() => closeDialog("settings")} />
      <ProjectNotesDialog open={openDialogs.has("notes")} onClose={() => closeDialog("notes")} />
      <QrCodeDialog open={openDialogs.has("qr")} onClose={() => closeDialog("qr")} />
      <ImageTraceDialog open={openDialogs.has("trace")} onClose={() => closeDialog("trace")} />
      <MaterialTestDialog
        open={openDialogs.has("materialTest")}
        onClose={() => closeDialog("materialTest")}
      />
      <SvgImportDialog
        open={openDialogs.has("svgImport")}
        svgContent={dialogData.svgContent}
        onClose={() => {
          closeDialog("svgImport");
          setDialogData({ svgContent: null });
        }}
      />
      <ImageImportDialog
        open={openDialogs.has("imageImport")}
        imageData={dialogData.pendingImage?.data ?? null}
        fileName={dialogData.pendingImage?.name ?? ""}
        imageWidth={dialogData.pendingImage?.width ?? 0}
        imageHeight={dialogData.pendingImage?.height ?? 0}
        widthMmOverride={dialogData.pendingImage?.widthMm}
        heightMmOverride={dialogData.pendingImage?.heightMm}
        detectedDpi={dialogData.pendingImage?.detectedDpi}
        onClose={() => {
          closeDialog("imageImport");
          setDialogData({ pendingImage: null });
        }}
        onImported={(autoTrace) => {
          if (dialogData.pendingImage && autoTrace) {
            setTimeout(() => openImageTrace(), 100);
          }
        }}
      />
      <DitherPreviewDialog
        open={openDialogs.has("ditherPreview")}
        objectId={dialogData.ditherPreviewObjectId}
        onClose={() => {
          closeDialog("ditherPreview");
          setDialogData({ ditherPreviewObjectId: null });
        }}
      />
      <PdfImportDialog
        open={openDialogs.has("pdfImport")}
        pdfData={dialogData.pendingPdf?.data ?? null}
        fileName={dialogData.pendingPdf?.name ?? ""}
        onClose={() => {
          closeDialog("pdfImport");
          setDialogData({ pendingPdf: null });
        }}
        onImport={(imageData, widthMm, heightMm) => {
          closeDialog("pdfImport");
          // width/height here are mm (from PDF points); pass pixel dims as 0 (unused when mm provided)
          openImageImport(
            imageData,
            dialogData.pendingPdf?.name ?? "pdf-page.png",
            0,
            0,
            widthMm,
            heightMm
          );
        }}
        onImportVector={importPdfVectors}
        generateId={generateId}
      />
      <VariableTextDialog
        open={openDialogs.has("variableText")}
        onClose={() => closeDialog("variableText")}
      />
      <NestingDialog open={openDialogs.has("nesting")} onClose={() => closeDialog("nesting")} />
      <ShortcutOverlay />

      {/* First-launch onboarding */}
      {showOnboarding && <OnboardingOverlay onClose={() => setShowOnboarding(false)} />}

      {/* Recovery offer modal */}
      {recoveryOffer && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.6)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 9999,
          }}
        >
          <div
            ref={trapRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="recovery-dialog-title"
            style={{
              background: "var(--bg-panel)",
              border: "1px solid var(--border)",
              borderRadius: "8px",
              padding: "24px",
              maxWidth: "360px",
              width: "90%",
            }}
          >
            <h3
              id="recovery-dialog-title"
              style={{ margin: "0 0 8px", fontSize: "14px", color: "var(--text-primary)" }}
            >
              Recover unsaved work?
            </h3>
            <p style={{ margin: "0 0 16px", fontSize: "12px", color: "var(--text-secondary)" }}>
              Found auto-saved project from {new Date(recoveryOffer.timestamp).toLocaleString()}.
            </p>
            <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end" }}>
              <button
                onClick={() => {
                  clearRecoveryFile();
                  setRecoveryOffer(null);
                }}
                style={{
                  padding: "6px 12px",
                  fontSize: "12px",
                  background: "var(--bg-input)",
                  border: "1px solid var(--border)",
                  borderRadius: "4px",
                  color: "var(--text-primary)",
                  cursor: "pointer",
                }}
              >
                Discard
              </button>
              <button
                ref={restoreRef}
                onClick={async () => {
                  const result = await checkRecoveryFile();
                  if (result) {
                    // W1b: recovery files load through the SAME migration
                    // wrapper as every other loader — old recovery files are
                    // legacy-convention and were previously the one loader
                    // that bypassed migrations entirely.
                    // P3-A: validate structure before loading (corrupt recovery
                    // files should surface an error, not crash the app).
                    const validated = parseAndValidateProject(
                      JSON.stringify(result.project),
                      "recovery.kerf"
                    );
                    if (validated && loadProjectWithMigrations(validated)) {
                      // Nothing but recovery.kerf holds this work yet: it is unsaved.
                      useStore.getState().setDirty(true);
                      claimRecoveryFile();
                    }
                  }
                  setRecoveryOffer(null);
                }}
                style={{
                  padding: "6px 12px",
                  fontSize: "12px",
                  background: "var(--accent, #4a90e2)",
                  border: "none",
                  borderRadius: "4px",
                  color: "#fff",
                  cursor: "pointer",
                }}
              >
                Restore
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
