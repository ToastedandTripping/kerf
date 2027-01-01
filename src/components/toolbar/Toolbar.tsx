import { Fragment } from "react";
import { useStore } from "../../app/store";
import type { ToolType } from "../../app/types";
import { handleToolChange } from "../../lib/tools/toolHandler";

const tools: { type: ToolType; label: string; shortcut: string }[] = [
  { type: "select", label: "Select", shortcut: "V" },
  { type: "rectangle", label: "Rectangle", shortcut: "R" },
  { type: "ellipse", label: "Ellipse", shortcut: "E" },
  { type: "line", label: "Line", shortcut: "L" },
  { type: "pen", label: "Pen", shortcut: "P" },
  { type: "text", label: "Text", shortcut: "T" },
  { type: "node", label: "Node Edit", shortcut: "N" },
  { type: "measure", label: "Measure", shortcut: "M" },
  { type: "pan", label: "Pan", shortcut: "H" },
];

export function Toolbar() {
  const activeTool = useStore((s) => s.activeTool);
  const setActiveTool = useStore((s) => s.setActiveTool);

  return (
    <div
      role="toolbar"
      aria-label="Drawing tools"
      style={{
        width: "var(--toolbar-width)",
        background: "var(--bg-panel)",
        borderRight: "1px solid var(--border)",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        paddingTop: "8px",
        gap: "2px",
      }}
    >
      {tools.map((tool) => (
        <Fragment key={tool.type}>
          {tool.type === "node" && (
            <div
              aria-hidden="true"
              style={{
                width: "20px",
                height: "1px",
                background: "var(--border)",
                margin: "6px 0", // 6px + the 2px gap = 8px each side
                flexShrink: 0,
              }}
            />
          )}
          <ToolButton
            tool={tool}
            active={activeTool === tool.type}
            onClick={() => {
              const previousTool = activeTool;
              setActiveTool(tool.type);
              handleToolChange(tool.type, previousTool);
            }}
          />
        </Fragment>
      ))}
    </div>
  );
}

function ToolButton({
  tool,
  active,
  onClick,
}: {
  tool: (typeof tools)[number];
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      title={`${tool.label} (${tool.shortcut})`}
      aria-label={tool.label}
      aria-pressed={active}
      style={{
        width: "36px",
        height: "36px",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        border: "none",
        borderRadius: "var(--radius-md)",
        background: active ? "var(--bg-selected)" : "transparent",
        // Selected like the align buttons: the light blue and a ring, so the
        // active glyph is not the faintest in the column (P51).
        color: active ? "var(--accent-text)" : "var(--text-secondary)",
        boxShadow: active ? "inset 0 0 0 1px var(--accent)" : "none",
        cursor: "pointer",
        transition: "background 0.1s, color 0.1s",
      }}
      onMouseEnter={(e) => {
        if (!active) e.currentTarget.style.background = "var(--bg-hover)";
      }}
      onMouseLeave={(e) => {
        if (!active) e.currentTarget.style.background = "transparent";
      }}
    >
      <ToolIcon type={tool.type} />
    </button>
  );
}

function ToolIcon({ type }: { type: ToolType }) {
  const size = 18;
  // One family: 1.5 stroke, round caps and joins on every glyph (P51).
  const s = {
    width: size,
    height: size,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };

  switch (type) {
    case "select":
      return (
        <svg {...s} viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5">
          <path
            d="M4 2L4 14L7.5 10.5L11 15L13 14L9.5 9.5L14 9L4 2Z"
            fill="currentColor"
            stroke="none"
          />
        </svg>
      );
    case "rectangle":
      return (
        <svg {...s} viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5">
          <rect x="3" y="4" width="12" height="10" rx="1" />
        </svg>
      );
    case "ellipse":
      return (
        <svg {...s} viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5">
          <ellipse cx="9" cy="9" rx="6" ry="5" />
        </svg>
      );
    case "line":
      return (
        <svg {...s} viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5">
          <line x1="3" y1="15" x2="15" y2="3" />
          <circle cx="3" cy="15" r="1.5" fill="currentColor" />
          <circle cx="15" cy="3" r="1.5" fill="currentColor" />
        </svg>
      );
    case "pen":
      return (
        <svg {...s} viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M3 15Q6 8 9 9Q12 10 15 3" />
          <circle cx="3" cy="15" r="1.5" fill="currentColor" />
          <circle cx="15" cy="3" r="1.5" fill="currentColor" />
        </svg>
      );
    case "text":
      return (
        <svg {...s} viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M4 4.5h10M9 4.5V15" />
        </svg>
      );
    case "node":
      return (
        <svg {...s} viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M3 14Q9 2 15 14" />
          <rect x="1" y="12" width="4" height="4" fill="currentColor" />
          <rect x="13" y="12" width="4" height="4" fill="currentColor" />
          <circle cx="9" cy="5" r="2" fill="none" stroke="currentColor" />
        </svg>
      );
    case "positionLaser":
      return (
        <svg {...s} viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5">
          <circle cx="9" cy="9" r="3" />
          <line x1="9" y1="2" x2="9" y2="5" />
          <line x1="9" y1="13" x2="9" y2="16" />
          <line x1="2" y1="9" x2="5" y2="9" />
          <line x1="13" y1="9" x2="16" y2="9" />
        </svg>
      );
    case "measure":
      // Ruler icon: a horizontal ruler with tick marks
      return (
        <svg {...s} viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5">
          <rect x="2" y="6" width="14" height="6" rx="1" />
          <line x1="5" y1="6" x2="5" y2="9" />
          <line x1="9" y1="6" x2="9" y2="10" />
          <line x1="13" y1="6" x2="13" y2="9" />
        </svg>
      );
    case "pan":
      // Hand icon: an open hand (5 fingers)
      return (
        <svg {...s} viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M9 14V7" />
          <path d="M6.5 13.5V6" />
          <path d="M11.5 13.5V6" />
          <path d="M4 12.5V9" />
          <path d="M14 12.5V9" />
          <path d="M4 12.5C4 14.5 5 16 9 16C13 16 14 14.5 14 12.5" />
        </svg>
      );
    default:
      // assertNever: TypeScript will error here at compile time if a ToolType case is missing.
      // At runtime this throws, making a missed case fail loud.
      throw new Error(`ToolIcon: unhandled tool type "${type as string}"`);
  }
}
