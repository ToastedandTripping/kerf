/**
 * A line on the canvas for two things nothing else shows: a traced picture that
 * the job will still burn, and a hidden picture, which the canvas does not draw
 * and no click can reach. It describes the picture, never the trace, so it
 * stays true if the trace is deleted.
 */
import { useMemo, useState, type CSSProperties } from "react";
import { useStore } from "../../app/store";
import type { DesignObject, Layer } from "../../app/types";

/** Every picture in the tree, at any group depth. A plain walk: this runs on
 *  every drag frame, so nothing is composed or placed here. */
export function picturesIn(objects: DesignObject[]): DesignObject[] {
  return objects.flatMap((o) => {
    if (o.type === "group" && o.children) return picturesIn(o.children);
    return o.type === "image" && o.imageData ? [o] : [];
  });
}

/** The generator's rule for which layer a picture is sent on. */
function layerOf(picture: DesignObject, layers: Layer[]): Layer | undefined {
  return layers.find((l) => l.index === picture.layerIndex) || layers[0];
}

/** One undo step over several pictures. */
function change(type: string, pictures: DesignObject[], partial: Partial<DesignObject>) {
  const store = useStore.getState();
  store.withUndo(type, () => {
    store.updateObjects(pictures.map((p) => ({ id: p.id, partial })));
    if (partial.visible !== false) return;
    // Nothing unseen may stay selected, or Delete would remove it: that goes
    // for a group holding one too.
    const hiding = new Set(pictures.map((p) => p.id));
    const holds = (o: DesignObject): boolean => hiding.has(o.id) || !!o.children?.some(holds);
    const holders = new Set(store.objects.filter(holds).map((o) => o.id));
    store.setSelectedIds(store.selectedIds.filter((id) => !holders.has(id) && !hiding.has(id)));
  });
}

const buttonStyle: CSSProperties = {
  minWidth: 24,
  minHeight: 24,
  padding: "3px 10px",
  fontSize: "var(--text-sm)",
  color: "var(--text-primary)",
  background: "var(--bg-input)",
  border: "1px solid var(--border-control)",
  borderRadius: "var(--radius-sm)",
  cursor: "pointer",
};

const boxStyle: CSSProperties = {
  pointerEvents: "auto",
  background: "var(--bg-panel)",
  border: "1px solid var(--border-control)",
  borderRadius: "var(--radius-md)",
  boxShadow: "var(--shadow-panel)",
};

interface RowProps {
  words: string;
  actions: Array<[string, () => void]>;
  maxWidth: string;
}

function Row({ words, actions, maxWidth }: RowProps) {
  return (
    <div
      style={{
        ...boxStyle,
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 8,
        maxWidth,
        padding: "8px 12px",
      }}
    >
      <p
        style={{
          flex: "1 1 240px",
          fontSize: "var(--text-sm)",
          color: "var(--text-primary)",
          overflowWrap: "anywhere",
        }}
      >
        {words}
      </p>
      {actions.map(([label, act]) => (
        <button key={label} type="button" style={buttonStyle} onClick={act}>
          {label}
        </button>
      ))}
    </div>
  );
}

export function TracedPictureNotice() {
  const objects = useStore((s) => s.objects);
  const layers = useStore((s) => s.layers);
  const projectEpoch = useStore((s) => s.projectEpoch);
  const previewOpen = useStore((s) => s.previewVisible && s.gcodeResult !== null);

  // "Got it" shrinks the hidden row to a small button. A project just opened
  // starts that way; the button stays as long as a picture is hidden.
  const [shrunk, setShrunk] = useState(false);
  const [seenEpoch, setSeenEpoch] = useState(projectEpoch);
  if (seenEpoch !== projectEpoch) {
    setSeenEpoch(projectEpoch);
    setShrunk(true);
  }

  const { sent, hidden } = useMemo(() => {
    const pictures = picturesIn(objects);
    return {
      sent: pictures.filter((p) => {
        const layer = layerOf(p, layers);
        return p.traced && p.visible && layer?.visible && layer.output !== false;
      }),
      hidden: pictures.filter((p) => !p.visible),
    };
  }, [objects, layers]);

  function hide() {
    setShrunk(false);
    change("hide-picture", sent, { visible: false });
  }

  const oneSent = sent.length === 1;
  const oneHidden = hidden.length === 1;
  // The job preview puts its figures in the top corners of the canvas, so each
  // side keeps 195px clear while it is open.
  const rowWidth = previewOpen
    ? "min(100%, clamp(220px, calc(100vw - var(--toolbar-width) - var(--panel-width) - 390px), 500px))"
    : "min(500px, 100%)";

  return (
    // Always mounted, so a screen reader hears a row arrive. Under the
    // right-click menu (101) and dialogs. The job preview is at 100 and comes
    // earlier in the document, so 100 is over it; without it, 99 also leaves
    // the menu's click-away layer on top.
    <div
      role="status"
      style={{
        position: "fixed",
        top: "calc(var(--menubar-height) + 56px)",
        left: "calc(var(--toolbar-width) + 24px)",
        right: "calc(var(--panel-width) + 24px)",
        zIndex: previewOpen ? 100 : 99,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: 6,
        pointerEvents: "none",
      }}
    >
      {sent.length > 0 && (
        <Row
          maxWidth={rowWidth}
          words={
            oneSent
              ? `${sent[0].name} has been traced and is still on the ${layerOf(sent[0], layers)!.name} layer, so the job will burn it too.`
              : `${sent.length} traced pictures are still on layers in the job, so the job will burn them too.`
          }
          actions={[
            [oneSent ? "Hide the picture" : "Hide them", hide],
            [
              oneSent ? "Leave it" : "Leave them",
              () => change("leave-picture", sent, { traced: undefined }),
            ],
          ]}
        />
      )}
      {hidden.length > 0 &&
        (shrunk ? (
          <button
            type="button"
            style={{ ...buttonStyle, ...boxStyle }}
            onClick={() => setShrunk(false)}
          >
            {oneHidden ? "1 picture hidden" : `${hidden.length} pictures hidden`}
          </button>
        ) : (
          <Row
            maxWidth={rowWidth}
            words={
              oneHidden
                ? `${hidden[0].name} is hidden, so it will be left out the next time you generate.`
                : `${hidden.length} pictures are hidden, so they will be left out the next time you generate.`
            }
            actions={[
              [
                oneHidden ? "Show it" : "Show them",
                () => change("show-picture", hidden, { visible: true }),
              ],
              ["Got it", () => setShrunk(true)],
            ]}
          />
        ))}
    </div>
  );
}
