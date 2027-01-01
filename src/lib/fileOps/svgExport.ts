import { useStore } from "../../app/store";
import { composeGroupChild } from "../geometry";
import type { DesignObject } from "../../app/types";

function elementTransform(obj: DesignObject): string {
  const t = obj.transform;
  const cx = t.x + t.width / 2;
  const cy = t.y + t.height / 2;
  const rotation = t.rotation || 0;
  let list = Math.abs(rotation) > 0.001 ? `rotate(${rotation}, ${cx}, ${cy})` : "";
  const sx = t.scaleX ?? 1;
  const sy = t.scaleY ?? 1;
  if ((obj.type === "image" || obj.type === "text") && (sx < 0 || sy < 0)) {
    const flip = `translate(${cx}, ${cy}) scale(${sx < 0 ? -1 : 1}, ${sy < 0 ? -1 : 1}) translate(${-cx}, ${-cy})`;
    list = list ? `${list} ${flip}` : flip;
  }
  return list ? ` transform="${list}"` : "";
}

export function exportSvgContent(): string {
  const store = useStore.getState();
  const { objects, workspaceWidth, workspaceHeight } = store;

  let elements = "";

  function emitObject(obj: DesignObject): void {
    if (!obj.visible) return;

    // W1c (Fix 4): groups flatten through the ONE shared composition
    // (composeGroupChild — same function as the Viewport and gcodeGen) so
    // children export world-frame instead of silently vanishing. Child
    // `visible` is honored per child. Group semantics themselves do NOT
    // survive the round-trip (children come back top-level unless a
    // multi-subpath re-import re-groups them) — by design, minimal fix.
    if (obj.type === "group" && obj.children) {
      for (const child of obj.children) {
        emitObject(composeGroupChild(child, obj));
      }
      return;
    }

    const t = obj.transform;
    const stroke = obj.stroke;
    const sw = obj.strokeWidth;
    const fill = obj.fill || "none";
    const opacity = obj.opacity < 1 ? ` opacity="${obj.opacity}"` : "";

    // Emit rotate transform for rotated objects.
    // Center = AABB center (x+w/2, y+h/2), consistent with D2 rotation-center convention.
    // P3-A: now applied to path/line as well (was previously missing).
    // refresh-cut-vs-screen F4: image and text flips (negative scaleX/scaleY)
    // export as a mirror about the same centre, flip-then-rotate (R·F; SVG
    // applies the list right-to-left) — both the screen and the cut honour
    // them. Rect/ellipse/path/line/group flips are inert on screen and in the
    // cut, so they are deliberately NOT exported.
    const rotTransform = elementTransform(obj);

    switch (obj.type) {
      case "rectangle": {
        // The cut limits a radius to half the shorter side. SVG limits each axis on
        // its own, so a larger number would be read back as oval corners.
        const radius = Math.min(obj.cornerRadius || 0, t.width / 2, t.height / 2);
        const rx = radius > 0 ? ` rx="${radius}"` : "";
        elements += `  <rect x="${t.x}" y="${t.y}" width="${t.width}" height="${t.height}"${rx} fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${opacity}${rotTransform}/>\n`;
        break;
      }
      case "ellipse": {
        const cx = t.x + t.width / 2;
        const cy = t.y + t.height / 2;
        elements += `  <ellipse cx="${cx}" cy="${cy}" rx="${t.width / 2}" ry="${t.height / 2}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${opacity}${rotTransform}/>\n`;
        break;
      }
      case "line": {
        if (obj.points && obj.points.length >= 2) {
          elements += `  <line x1="${obj.points[0].x}" y1="${obj.points[0].y}" x2="${obj.points[1].x}" y2="${obj.points[1].y}" stroke="${stroke}" stroke-width="${sw}"${opacity}${rotTransform}/>\n`;
        }
        break;
      }
      case "path": {
        if (obj.points && obj.points.length >= 2) {
          let d = `M${obj.points[0].x},${obj.points[0].y}`;
          for (let i = 1; i < obj.points.length; i++) {
            const pt = obj.points[i];
            const prev = obj.points[i - 1];
            if (prev.handleOut && pt.handleIn) {
              d += ` C${prev.handleOut.x},${prev.handleOut.y} ${pt.handleIn.x},${pt.handleIn.y} ${pt.x},${pt.y}`;
            } else {
              d += ` L${pt.x},${pt.y}`;
            }
          }
          if (obj.closed) {
            // W1c (Fix 4): serialize the CLOSING curve's handles — Z alone
            // closes with a straight chord, silently degrading the closing
            // curve the cut pipeline now (F2) executes faithfully. Same
            // condition as the Viewport's closing-segment render.
            const last = obj.points[obj.points.length - 1];
            const first = obj.points[0];
            if (last.handleOut && first.handleIn) {
              d += ` C${last.handleOut.x},${last.handleOut.y} ${first.handleIn.x},${first.handleIn.y} ${first.x},${first.y}`;
            }
            d += " Z";
          }
          elements += `  <path d="${d}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${opacity}${rotTransform}/>\n`;
        }
        break;
      }
      case "text": {
        if (obj.text) {
          const fs = obj.fontSize || 16;
          const ff = obj.fontFamily || "sans-serif";
          const textFill = obj.fill || obj.stroke || "#e8e8e8";
          const align = obj.textAlign ?? "left";
          const anchor = align === "center" ? "middle" : align === "right" ? "end" : "start";
          const lines = obj.text.split("\n");
          if (lines.length === 1) {
            const textY = t.y + fs;
            const escaped = obj.text
              .replace(/&/g, "&amp;")
              .replace(/</g, "&lt;")
              .replace(/>/g, "&gt;");
            const anchorX =
              align === "center" ? t.x + t.width / 2 : align === "right" ? t.x + t.width : t.x;
            elements += `  <text x="${anchorX}" y="${textY}" font-size="${fs}" font-family="${ff}" fill="${textFill}" text-anchor="${anchor}"${opacity}${rotTransform}>${escaped}</text>\n`;
          } else {
            const anchorX =
              align === "center" ? t.x + t.width / 2 : align === "right" ? t.x + t.width : t.x;
            elements += `  <text x="${anchorX}" y="${t.y + fs}" font-size="${fs}" font-family="${ff}" fill="${textFill}" text-anchor="${anchor}"${opacity}${rotTransform}>\n`;
            for (let li = 0; li < lines.length; li++) {
              const escaped = lines[li]
                .replace(/&/g, "&amp;")
                .replace(/</g, "&lt;")
                .replace(/>/g, "&gt;");
              const dyAttr = li === 0 ? "" : ` dy="${fs * 1.3}"`;
              elements += `    <tspan x="${anchorX}"${dyAttr}>${escaped}</tspan>\n`;
            }
            elements += `  </text>\n`;
          }
        }
        break;
      }
      case "image": {
        if (obj.imageData) {
          elements += `  <image x="${t.x}" y="${t.y}" width="${t.width}" height="${t.height}" href="${obj.imageData}"${opacity}${rotTransform}/>\n`;
        }
        break;
      }
    }
  }

  for (const obj of objects) emitObject(obj);

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${workspaceWidth}mm" height="${workspaceHeight}mm" viewBox="0 0 ${workspaceWidth} ${workspaceHeight}">
${elements}</svg>`;
}
