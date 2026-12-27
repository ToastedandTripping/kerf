/** True on macOS. The webview reports "MacIntel" on Intel and Apple silicon alike. */
export function isMac(): boolean {
  return navigator.platform.startsWith("Mac");
}
