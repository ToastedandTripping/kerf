/**
 * Every aria-modal surface in the app, with the props that mount it open. A test helper, not a
 * test file.
 *
 * `scanModalFiles()` is the same source walk as modalFocusContainment.test.tsx, so a test can
 * require an entry for every file that renders aria-modal="true": a new modal without one fails.
 *
 * The recovery prompt lives inside App. `vi.mock` is per file, so a test file that mounts these
 * entries declares App's module mocks itself (the autosave recovery answer and the heavy
 * children).
 */
import fs from "node:fs";
import path from "node:path";
import { useState, type ReactElement } from "react";
import { render, act } from "@testing-library/react";
import { vi } from "vitest";
import App from "../../app/App";
import { useStore } from "../../app/store";
import type { DesignObject } from "../../app/types";
import { CommandPalette } from "../../components/topbar/CommandPalette";
import { DitherPreviewDialog } from "../../components/panels/DitherPreviewDialog";
import { GrblSettingsDialog } from "../../components/panels/GrblSettingsDialog";
import { ImageImportDialog } from "../../components/panels/ImageImportDialog";
import { ImageTraceDialog } from "../../components/panels/ImageTraceDialog";
import { MaterialTestDialog } from "../../components/panels/MaterialTestDialog";
import { NestingDialog } from "../../components/panels/NestingDialog";
import { OnboardingOverlay } from "../../components/panels/OnboardingOverlay";
import { PdfImportDialog } from "../../components/panels/PdfImportDialog";
import { PowerCurveEditor, PRESETS } from "../../components/panels/PowerCurveEditor";
import { ProjectNotesDialog } from "../../components/panels/ProjectNotesDialog";
import { QrCodeDialog } from "../../components/panels/QrCodeDialog";
import { SettingsDialog } from "../../components/panels/SettingsDialog";
import { ShortcutOverlay } from "../../components/panels/ShortcutOverlay";
import { SvgImportDialog } from "../../components/panels/SvgImportDialog";
import { VariableTextDialog } from "../../components/panels/VariableTextDialog";

const SRC = path.resolve(__dirname, "../..");

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) return d.name === "__tests__" ? [] : walk(p);
    return d.name.endsWith(".tsx") ? [p] : [];
  });
}

/** Every .tsx under src that renders aria-modal="true", relative to src. */
export function scanModalFiles(): string[] {
  return walk(SRC)
    .filter((f) => /aria-modal="true"/.test(fs.readFileSync(f, "utf8")))
    .map((f) => path.relative(SRC, f).split(path.sep).join("/"));
}

export interface MountedSurface {
  /** The open surface's aria-modal element, or null if nothing is open. */
  dialog: () => HTMLElement | null;
  /** Whether the surface has asked to close. */
  escapeClosed: () => boolean;
}

export interface Surface {
  name: string;
  /** Source file, relative to src. */
  file: string;
  closesOnEscape: boolean;
  /** An import window: it closes itself when the machine becomes busy, so it never sits over
   *  STOP (useImportGate). Every other surface stays open in every state. */
  closesWhenBusy?: boolean;
  mount: () => Promise<MountedSurface>;
}

/** The states in which an import window closes itself, as the store holds them now. Written out
 *  here, apart from the gate's own rule, so the tests that use it also hold that rule. */
export function machineBusy(): boolean {
  const s = useStore.getState();
  return (
    s.jobRunning ||
    s.motionPending ||
    s.machineState === "run" ||
    s.machineState === "hold" ||
    s.machineState === "door"
  );
}

const openModal = () => document.querySelector<HTMLElement>('[aria-modal="true"]');

const IMAGE: DesignObject = {
  id: "registry-image",
  type: "image",
  name: "registry image",
  transform: { x: 0, y: 0, width: 10, height: 10, rotation: 0, scaleX: 1, scaleY: 1 },
  layerIndex: 0,
  visible: true,
  locked: false,
  fill: null,
  stroke: "#4a90e2",
  strokeWidth: 1,
  opacity: 1,
  imageData: "data:image/png;base64,AAAA",
};

function selectImage(): void {
  useStore.setState({
    objects: [IMAGE],
    objectsById: new Map([[IMAGE.id, IMAGE]]),
    selectedIds: [IMAGE.id],
    selectedSet: new Set([IMAGE.id]),
  });
}

/** A surface opened by props: it "closes" by calling onClose. */
function byProps(
  element: (onClose: () => void) => ReactElement,
  prepare?: () => void
): () => Promise<MountedSurface> {
  return async () => {
    prepare?.();
    const onClose = vi.fn();
    render(element(onClose));
    await act(async () => {});
    return { dialog: openModal, escapeClosed: () => onClose.mock.calls.length > 0 };
  };
}

/** A surface opened by props that can close itself: as in the app, asking to close closes it,
 *  and it stays closed. */
function byPropsClosing(
  element: (open: boolean, onClose: () => void) => ReactElement
): () => Promise<MountedSurface> {
  return async () => {
    const asked = vi.fn();
    function Host() {
      const [open, setOpen] = useState(true);
      return element(open, () => {
        asked();
        setOpen(false);
      });
    }
    render(<Host />);
    await act(async () => {});
    return { dialog: openModal, escapeClosed: () => asked.mock.calls.length > 0 };
  };
}

/** A surface opened through the store's openDialogs. */
function byStore(name: string, element: () => ReactElement): () => Promise<MountedSurface> {
  return async () => {
    useStore.getState().openDialog(name);
    render(element());
    await act(async () => {});
    return {
      dialog: openModal,
      escapeClosed: () => !useStore.getState().openDialogs.has(name),
    };
  };
}

export const SURFACES: Surface[] = [
  {
    name: "Preferences",
    file: "components/panels/SettingsDialog.tsx",
    closesOnEscape: true,
    mount: byProps((onClose) => <SettingsDialog open onClose={onClose} />),
  },
  {
    name: "GRBL settings",
    file: "components/panels/GrblSettingsDialog.tsx",
    closesOnEscape: true,
    mount: byProps((onClose) => <GrblSettingsDialog open onClose={onClose} />),
  },
  {
    name: "Project notes",
    file: "components/panels/ProjectNotesDialog.tsx",
    closesOnEscape: true,
    mount: byProps((onClose) => <ProjectNotesDialog open onClose={onClose} />),
  },
  {
    name: "QR code",
    file: "components/panels/QrCodeDialog.tsx",
    closesOnEscape: true,
    mount: byProps((onClose) => <QrCodeDialog open onClose={onClose} />),
  },
  {
    name: "Trace, no image",
    file: "components/panels/ImageTraceDialog.tsx",
    closesOnEscape: true,
    mount: byProps((onClose) => <ImageTraceDialog open onClose={onClose} />),
  },
  {
    name: "Trace",
    file: "components/panels/ImageTraceDialog.tsx",
    closesOnEscape: true,
    mount: byProps((onClose) => <ImageTraceDialog open onClose={onClose} />, selectImage),
  },
  {
    name: "Material test",
    file: "components/panels/MaterialTestDialog.tsx",
    closesOnEscape: true,
    mount: byProps((onClose) => <MaterialTestDialog open onClose={onClose} />),
  },
  {
    name: "SVG import",
    file: "components/panels/SvgImportDialog.tsx",
    closesOnEscape: true,
    closesWhenBusy: true,
    mount: byPropsClosing((open, onClose) => (
      <SvgImportDialog
        open={open}
        svgContent='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="5" height="5" stroke="#ff0000"/></svg>'
        onClose={onClose}
      />
    )),
  },
  {
    name: "Image import",
    file: "components/panels/ImageImportDialog.tsx",
    closesOnEscape: true,
    closesWhenBusy: true,
    mount: byPropsClosing((open, onClose) => (
      <ImageImportDialog
        open={open}
        imageData={IMAGE.imageData!}
        fileName="registry.png"
        imageWidth={10}
        imageHeight={10}
        onClose={onClose}
        onImported={vi.fn()}
      />
    )),
  },
  {
    name: "PDF import",
    file: "components/panels/PdfImportDialog.tsx",
    closesOnEscape: true,
    closesWhenBusy: true,
    mount: byPropsClosing((open, onClose) => (
      <PdfImportDialog
        open={open}
        pdfData={new ArrayBuffer(8)}
        fileName="registry.pdf"
        onClose={onClose}
        onImport={vi.fn()}
      />
    )),
  },
  {
    name: "Variable text",
    file: "components/panels/VariableTextDialog.tsx",
    closesOnEscape: true,
    mount: byProps((onClose) => <VariableTextDialog open onClose={onClose} />),
  },
  {
    name: "Nesting",
    file: "components/panels/NestingDialog.tsx",
    closesOnEscape: true,
    mount: byProps((onClose) => <NestingDialog open onClose={onClose} />),
  },
  {
    name: "Dither preview",
    file: "components/panels/DitherPreviewDialog.tsx",
    closesOnEscape: true,
    mount: byProps(
      (onClose) => <DitherPreviewDialog open objectId={IMAGE.id} onClose={onClose} />,
      selectImage
    ),
  },
  {
    name: "Power curve",
    file: "components/panels/PowerCurveEditor.tsx",
    closesOnEscape: true,
    mount: byProps((onClose) => (
      <PowerCurveEditor open points={PRESETS.Linear} onApply={vi.fn()} onClose={onClose} />
    )),
  },
  {
    name: "Shortcut sheet",
    file: "components/panels/ShortcutOverlay.tsx",
    closesOnEscape: true,
    mount: byStore("shortcuts", () => <ShortcutOverlay />),
  },
  {
    name: "Command palette",
    file: "components/topbar/CommandPalette.tsx",
    closesOnEscape: true,
    mount: byStore("commandPalette", () => <CommandPalette />),
  },
  {
    name: "Onboarding",
    file: "components/panels/OnboardingOverlay.tsx",
    closesOnEscape: false,
    mount: byProps((onClose) => <OnboardingOverlay onClose={onClose} />),
  },
  {
    name: "Recovery prompt",
    file: "app/App.tsx",
    closesOnEscape: false,
    mount: async () => {
      render(<App />);
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
      const dialog = () =>
        document.querySelector<HTMLElement>('[aria-labelledby="recovery-dialog-title"]');
      return { dialog, escapeClosed: () => dialog() === null };
    },
  },
];
