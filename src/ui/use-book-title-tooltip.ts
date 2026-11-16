import { nextTick, onBeforeUnmount, ref, useId, watch, type CSSProperties, type Ref } from 'vue';
import { popupPosition, popupViewport } from './popup-geometry';

const TOOLTIP_MAX_WIDTH = 360;
const TOOLTIP_MARGIN = 8;
const TOOLTIP_GAP = 8;
const TOOLTIP_LEAVE_DELAY_MS = 100;

export function useBookTitleTooltip(
  title: Ref<HTMLElement | undefined>,
  trigger: Ref<HTMLButtonElement | undefined>,
  tooltip: Ref<HTMLElement | undefined>,
  enabled: () => boolean,
  text: () => string,
) {
  const tooltipOpen = ref(false);
  const tooltipPlacement = ref<CSSProperties>({ visibility: 'hidden' });
  const tooltipId = useId();
  let tooltipAnchorBounds: DOMRect | undefined;
  let stopTooltipTracking: (() => void) | undefined;
  let cancelTooltipFocus: (() => void) | undefined;
  let cancelTooltipLeave: (() => void) | undefined;
  let pointerInside = false;
  let tooltipDismissed = false;

  function hideTooltip(): void {
    tooltipOpen.value = false;
    tooltipAnchorBounds = undefined;
    cancelTooltipFocus?.();
    cancelTooltipFocus = undefined;
    stopTooltipTracking?.();
    stopTooltipTracking = undefined;
    cancelTooltipLeave?.();
    cancelTooltipLeave = undefined;
  }

  function dismissTooltip(): void {
    tooltipDismissed = true;
    hideTooltip();
  }

  function positionTooltip(): void {
    const anchor = title.value;
    const popup = tooltip.value;
    const win = anchor?.ownerDocument.defaultView;
    if (!anchor || !popup || !win || !tooltipOpen.value) return;
    const { left, top, width, height } = popupViewport(anchor, TOOLTIP_MARGIN);
    const anchorBounds = anchor.getBoundingClientRect();
    tooltipAnchorBounds = anchorBounds;
    const bounds = popup.getBoundingClientRect();
    const above = anchorBounds.top - TOOLTIP_GAP - bounds.height;
    const below = anchorBounds.bottom + TOOLTIP_GAP;
    const preferredTop = above >= top ? above : below;
    const popupLeft = Math.max(left, Math.min(anchorBounds.left, left + width - bounds.width));
    const popupTop = Math.max(top, Math.min(preferredTop, top + height - bounds.height));
    tooltipPlacement.value = {
      maxWidth: `${Math.min(TOOLTIP_MAX_WIDTH, width)}px`,
      maxHeight: `${height}px`,
      ...popupPosition(popup, popupLeft, popupTop),
      visibility: 'visible',
    };
  }

  async function showTooltip(): Promise<void> {
    const element = title.value;
    if (!enabled() || tooltipDismissed || !element
      || (element.scrollHeight <= element.clientHeight && element.scrollWidth <= element.clientWidth)) return;
    cancelTooltipLeave?.();
    if (tooltipOpen.value) return;
    const doc = element.ownerDocument;
    const win = doc.defaultView;
    if (!win) {
      hideTooltip();
      return;
    }
    const { width, height } = popupViewport(element, TOOLTIP_MARGIN);
    tooltipPlacement.value = {
      visibility: 'hidden',
      maxWidth: `${Math.min(TOOLTIP_MAX_WIDTH, width)}px`,
      maxHeight: `${height}px`,
    };
    tooltipOpen.value = true;
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') dismissTooltip();
    };
    const scroll = (event: Event) => {
      if (tooltip.value && event.composedPath().includes(tooltip.value)) return;
      const bounds = element.getBoundingClientRect();
      // A focus-induced scroll event can arrive after the new position was measured.
      if (!tooltipAnchorBounds || bounds.top !== tooltipAnchorBounds.top || bounds.left !== tooltipAnchorBounds.left) {
        hideTooltip();
      }
    };
    doc.addEventListener('keydown', escape);
    win.addEventListener('scroll', scroll, true);
    win.addEventListener('resize', hideTooltip);
    win.visualViewport?.addEventListener('scroll', hideTooltip);
    win.visualViewport?.addEventListener('resize', hideTooltip);
    const initialWidth = element.clientWidth;
    const initialHeight = element.clientHeight;
    const resizeObserver = new win.ResizeObserver(() => {
      if (element.clientWidth !== initialWidth || element.clientHeight !== initialHeight) hideTooltip();
    });
    resizeObserver.observe(element);
    stopTooltipTracking = () => {
      doc.removeEventListener('keydown', escape);
      win.removeEventListener('scroll', scroll, true);
      win.removeEventListener('resize', hideTooltip);
      win.visualViewport?.removeEventListener('scroll', hideTooltip);
      win.visualViewport?.removeEventListener('resize', hideTooltip);
      resizeObserver.disconnect();
    };
    await nextTick();
    positionTooltip();
  }

  function pointerEnter(event: PointerEvent): void {
    if (!enabled() || event.pointerType !== 'mouse') return;
    pointerInside = true;
    tooltipDismissed = false;
    void showTooltip();
  }

  function pointerLeave(): void {
    pointerInside = false;
    if (!tooltipOpen.value) return;
    const win = title.value?.ownerDocument.defaultView;
    if (!win) return;
    cancelTooltipLeave?.();
    const timer = win.setTimeout(() => {
      if (!isTriggerFocused()) hideTooltip();
    }, TOOLTIP_LEAVE_DELAY_MS);
    cancelTooltipLeave = () => win.clearTimeout(timer);
  }

  function focusTitle(): void {
    if (!enabled()) return;
    tooltipDismissed = false;
    const win = title.value?.ownerDocument.defaultView;
    if (!win) return;
    cancelTooltipFocus?.();
    // Focus can scroll the card into view before its tooltip is positioned.
    const frame = win.requestAnimationFrame(() => {
      cancelTooltipFocus = undefined;
      if (isTriggerFocused()) void showTooltip();
    });
    cancelTooltipFocus = () => win.cancelAnimationFrame(frame);
  }

  function blurTitle(): void {
    if (!pointerInside) hideTooltip();
  }

  function isTriggerFocused(): boolean {
    const button = trigger.value;
    return !!button && button.ownerDocument.activeElement === button;
  }

  watch([enabled, text], hideTooltip);
  onBeforeUnmount(hideTooltip);

  return {
    tooltipOpen,
    tooltipPlacement,
    tooltipId,
    pointerEnter,
    pointerLeave,
    focusTitle,
    blurTitle,
    hideTooltip,
    dismissTooltip,
  };
}
