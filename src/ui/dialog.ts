export function isOutsideDialog(event: MouseEvent, dialog: HTMLElement | undefined): boolean {
  if (!dialog || event.target !== dialog) return false;
  const bounds = dialog.getBoundingClientRect();
  return event.clientX < bounds.left || event.clientX > bounds.right
    || event.clientY < bounds.top || event.clientY > bounds.bottom;
}

export function keepDialogFocus(event: KeyboardEvent, dialog: HTMLDialogElement | undefined): void {
  if (!dialog) return;
  const controls = dialog.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)');
  const first = controls[0];
  const last = controls[controls.length - 1];
  if (!first || !last) return;
  const active = dialog.ownerDocument.activeElement;
  if (event.shiftKey && active === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  }
}
