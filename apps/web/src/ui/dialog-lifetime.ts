// Let the active player respond to modal changes, including a sheet opening
// while a video is still loading. Focus alone is unreliable on touch screens.
export function openDialog(dialog: HTMLDialogElement) {
  const page = dialog.ownerDocument;
  const notify = () => page.dispatchEvent(new Event("orbit:dialogchange"));
  dialog.showModal();
  notify();
  return () => {
    dialog.close();
    // A replacement dialog may be opened by the same React commit.
    queueMicrotask(notify);
  };
}
