/** True while a dialog is open. An open dialog owns the keyboard. */
export function isModalOpen(): boolean {
  return document.querySelector('[aria-modal="true"]') !== null;
}
