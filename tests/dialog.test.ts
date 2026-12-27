import { describe, expect, it, vi } from 'vitest';
import { isOutsideDialog, keepDialogFocus } from '../src/ui/dialog';
import { popupViewport } from '../src/ui/popup-geometry';

const dialog = { getBoundingClientRect: () => ({ left: 100, top: 100, right: 400, bottom: 300 }) } as HTMLElement;
function click(x: number, y: number, target: EventTarget = dialog): MouseEvent {
  return { clientX: x, clientY: y, target } as MouseEvent;
}

describe('dialog outside dismissal', () => {
  it('distinguishes backdrop coordinates from clicks on the dialog padding', () => {
    expect(isOutsideDialog(click(50, 200), dialog)).toBe(true);
    expect(isOutsideDialog(click(200, 50), dialog)).toBe(true);
    expect(isOutsideDialog(click(450, 200), dialog)).toBe(true);
    expect(isOutsideDialog(click(200, 350), dialog)).toBe(true);
    expect(isOutsideDialog(click(110, 110), dialog)).toBe(false);
    expect(isOutsideDialog(click(100, 100), dialog)).toBe(false);
  });

  it('ignores other targets and already unmounted dialogs', () => {
    expect(isOutsideDialog(click(50, 50, {} as EventTarget), dialog)).toBe(false);
    expect(isOutsideDialog(click(50, 50), undefined)).toBe(false);
  });
});

describe('dialog keyboard focus', () => {
  it('wraps Tab at both ends and lets the browser handle intermediate controls', () => {
    const first = { focus: vi.fn() };
    const middle = { focus: vi.fn() };
    const last = { focus: vi.fn() };
    const ownerDocument = { activeElement: last };
    const modal = {
      ownerDocument,
      querySelectorAll: () => [first, middle, last],
    } as unknown as HTMLDialogElement;
    const preventDefault = vi.fn();
    const tab = (shiftKey: boolean) => keepDialogFocus({ shiftKey, preventDefault } as unknown as KeyboardEvent, modal);

    tab(false);
    expect(first.focus).toHaveBeenCalledOnce();
    ownerDocument.activeElement = first;
    tab(true);
    expect(last.focus).toHaveBeenCalledOnce();
    ownerDocument.activeElement = middle;
    tab(false);
    expect(preventDefault).toHaveBeenCalledTimes(2);
  });
});

describe('settings menu placement', () => {
  it('respects the scrolling modal but ignores the narrower pane behind it', () => {
    const pane = {
      clientLeft: 0, clientTop: 0, clientWidth: 200, clientHeight: 600,
      getBoundingClientRect: () => ({ left: 0, top: 0 }),
    };
    const modal = {
      parentElement: pane,
      clientLeft: 1, clientTop: 1, clientWidth: 400, clientHeight: 500,
      getBoundingClientRect: () => ({ left: 300, top: 50 }),
    };
    const anchor = {
      parentElement: modal,
      closest: (selector: string) => selector === 'dialog:modal' ? modal : null,
      ownerDocument: {
        defaultView: {
          innerWidth: 1000, innerHeight: 600,
          getComputedStyle: () => ({ overflowX: 'auto', overflowY: 'auto' }),
        },
      },
    } as unknown as HTMLElement;
    expect(popupViewport(anchor, 8)).toEqual({
      left: 309, top: 59, right: 693, bottom: 543, width: 384, height: 484,
    });
  });
});
