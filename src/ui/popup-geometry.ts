export interface PopupViewport {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export function popupViewport(anchor: HTMLElement, margin: number): PopupViewport {
  const win = anchor.ownerDocument.defaultView;
  const viewport = win?.visualViewport;
  let left = viewport?.offsetLeft ?? 0;
  let top = viewport?.offsetTop ?? 0;
  let right = left + (viewport?.width ?? win?.innerWidth ?? 0);
  let bottom = top + (viewport?.height ?? win?.innerHeight ?? 0);
  const outsideModal = anchor.closest('dialog:modal')?.parentElement;
  for (let parent = anchor.parentElement; parent && win && parent !== outsideModal; parent = parent.parentElement) {
    const style = win.getComputedStyle(parent);
    const paintContainment = /\b(strict|content|paint)\b/.test(style.contain);
    const clipsX = paintContainment || /^(auto|scroll|hidden|clip)$/.test(style.overflowX);
    const clipsY = paintContainment || /^(auto|scroll|hidden|clip)$/.test(style.overflowY);
    if (!clipsX && !clipsY) continue;
    const bounds = parent.getBoundingClientRect();
    if (clipsX) {
      left = Math.max(left, bounds.left + parent.clientLeft);
      right = Math.min(right, bounds.left + parent.clientLeft + parent.clientWidth);
    }
    if (clipsY) {
      top = Math.max(top, bounds.top + parent.clientTop);
      bottom = Math.min(bottom, bounds.top + parent.clientTop + parent.clientHeight);
    }
  }
  left += margin;
  top += margin;
  right = Math.max(left, right - margin);
  bottom = Math.max(top, bottom - margin);
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

export function popupPosition(popup: HTMLElement, left: number, top: number): {
  left: string;
  top: string;
} {
  const parent = popup.offsetParent;
  const bounds = parent?.getBoundingClientRect();
  return {
    left: `${left - (bounds?.left ?? 0) - (parent?.clientLeft ?? 0) + (parent?.scrollLeft ?? 0)}px`,
    top: `${top - (bounds?.top ?? 0) - (parent?.clientTop ?? 0) + (parent?.scrollTop ?? 0)}px`,
  };
}
