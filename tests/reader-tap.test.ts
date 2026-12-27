import { describe, expect, it, vi } from 'vitest';
import { bindReaderTaps, readerTapAction } from '../src/ui/reader-tap';

describe('mobile reading gestures', () => {
  const screen = { left: 0, top: 0, width: 390, height: 844 };

  it('toggles controls only in the middle half of the viewport', () => {
    expect(readerTapAction(195, 422, screen, false, false)).toBe('toggle');
    expect(readerTapAction(195, 422, screen, true, true)).toBe('toggle');
    expect(readerTapAction(195, 211, screen, false, true)).toBeUndefined();
    expect(readerTapAction(195, 633, screen, true, true)).toBeUndefined();
    expect(readerTapAction(195, 422, { ...screen, height: 0 }, true, true)).toBeUndefined();
  });

  it('turns pages at the sides only when paging with hidden controls', () => {
    expect(readerTapAction(30, 422, screen, true, true)).toBe('previous');
    expect(readerTapAction(360, 422, screen, true, true)).toBe('next');
    expect(readerTapAction(360, 422, screen, false, true)).toBeUndefined();
    expect(readerTapAction(30, 422, screen, true, false)).toBeUndefined();
    expect(readerTapAction(360, 65, screen, true, true)).toBeUndefined();
  });

  it('ignores drags, cancelled touches, links and selections and releases its listeners', () => {
    const selection = { isCollapsed: true };
    const element = Object.assign(new EventTarget(), {
      ownerDocument: { getSelection: () => selection },
      closest: vi.fn((_selector: string) => false),
    });
    const send = (type: string, x = 195) => element.dispatchEvent(Object.assign(new Event(type), {
      clientX: x, clientY: 422, pointerId: 1, isPrimary: true, button: 0,
    }));
    const tap = vi.fn();
    const remove = bindReaderTaps(element as unknown as HTMLElement, tap);
    send('pointerdown');
    send('pointermove', 230);
    send('click');
    send('pointerdown');
    send('pointercancel');
    send('click');
    element.closest.mockImplementationOnce(selector => selector.includes('[data-jbr-target]'));
    send('pointerdown');
    send('click');
    send('pointerdown');
    selection.isCollapsed = false;
    send('click');
    selection.isCollapsed = true;
    expect(tap).not.toHaveBeenCalled();
    send('pointerdown');
    send('click');
    expect(tap).toHaveBeenCalledWith(195, 422);
    remove();
    send('pointerdown');
    send('click');
    expect(tap).toHaveBeenCalledOnce();
  });
});
