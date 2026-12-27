/**
 * stopFailsafe.ts -- the message of last resort when Kerf cannot show a STOP's
 * result through the app. It writes straight into the page: no React node, no
 * store, no imports, so whatever failed elsewhere cannot take it down.
 */

/** The layer STOP and its outcome line are raised to. Every other z-index in
 *  the app stays below it. */
export const STOP_LAYER_Z = 1_000_000;

const FAILSAFE_ID = "kerf-stop-failsafe";

export const STOP_FAILSAFE_TEXT =
  "Kerf couldn't confirm the stop. Press the machine's emergency stop button now. Kerf hit an error while showing the stop's result, so don't rely on the job bar's stop line.";

export const BRIDGE_FALLBACK_TEXT =
  "Kerf's link to its machine engine switched to a fallback path, so it can no longer tell which commands have finished. Until you restart Kerf, STOP results show as unconfirmed, and you shouldn't open or save files while connected. Stop the machine first, then restart.";

/** Top of the window, never takes a click, and never covers STOP (which sits
 *  at the bottom of the sidebar). The solid danger fill keeps it readable over
 *  whatever is behind it. */
const FAILSAFE_STYLE = [
  "position: fixed",
  "top: 0",
  "left: 0",
  "right: 0",
  "pointer-events: none",
  `z-index: ${STOP_LAYER_Z}`,
  "box-sizing: border-box",
  "padding: 10px 16px",
  "font: 600 var(--text-md, 13px)/1.4 system-ui, sans-serif",
  "text-align: center",
  "color: #ffffff",
  "background: var(--danger-strong, #c62828)",
  "border-bottom: 2px solid var(--danger, #e24a4a)",
].join("; ");

/** Create or reuse the banner and set its text. */
export function showStopFailsafe(text: string = STOP_FAILSAFE_TEXT): void {
  // With no body nothing can reach the screen; the crash screen and the
  // machine's emergency stop are the path then.
  if (!document.body) return;
  let banner = document.getElementById(FAILSAFE_ID);
  if (!banner) {
    banner = document.createElement("div");
    banner.id = FAILSAFE_ID;
    banner.setAttribute("role", "alert");
    banner.setAttribute("style", FAILSAFE_STYLE);
    document.body.appendChild(banner);
  }
  banner.textContent = text;
}

export function hideStopFailsafe(): void {
  document.getElementById(FAILSAFE_ID)?.remove();
}
