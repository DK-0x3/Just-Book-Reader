import { READER_LINK_ATTRIBUTE } from '../domain/reader';

const MAX_DRIFT_PX = 10;
const MAX_TAP_MS = 500;
const interactive = `[${READER_LINK_ATTRIBUTE}], a, button, input, select, textarea, [contenteditable], [role="button"], nav`;

export function readerTapAction(
  x: number,
  y: number,
  bounds: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
  hidden: boolean,
  paginated: boolean,
): 'toggle' | 'previous' | 'next' | undefined {
  if (!bounds.width || !bounds.height) return;
  const horizontal = (x - bounds.left) / bounds.width;
  const vertical = (y - bounds.top) / bounds.height;
  if (vertical <= .25 || vertical >= .75 || horizontal < 0 || horizontal > 1) return;
  if (horizontal > .25 && horizontal < .75) return 'toggle';
  if (hidden && paginated) return horizontal <= .25 ? 'previous' : 'next';
}

export function bindReaderTaps(element: HTMLElement, tap: (x: number, y: number) => void): () => void {
  let start: PointerEvent | undefined;
  const blocked = (event: MouseEvent) => event.defaultPrevented
    || (event.target as Element | null)?.closest?.(interactive)
    || element.ownerDocument.getSelection()?.isCollapsed === false;
  const down = (event: PointerEvent) => {
    start = event.isPrimary && event.button === 0 && !blocked(event) ? event : undefined;
  };
  const cancel = () => {
    start = undefined;
  };
  const moved = (event: MouseEvent) => start
    && Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) > MAX_DRIFT_PX;
  const move = (event: PointerEvent) => {
    if (start && (event.pointerId !== start.pointerId || moved(event))) cancel();
  };
  const click = (event: MouseEvent) => {
    const valid = start && event.timeStamp - start.timeStamp <= MAX_TAP_MS && !moved(event) && !blocked(event);
    cancel();
    if (valid) tap(event.clientX, event.clientY);
  };
  element.addEventListener('pointerdown', down);
  element.addEventListener('pointermove', move);
  element.addEventListener('pointercancel', cancel);
  element.addEventListener('contextmenu', cancel);
  element.addEventListener('click', click);
  return () => {
    element.removeEventListener('pointerdown', down);
    element.removeEventListener('pointermove', move);
    element.removeEventListener('pointercancel', cancel);
    element.removeEventListener('contextmenu', cancel);
    element.removeEventListener('click', click);
  };
}
