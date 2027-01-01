import type { ReaderBook, ReaderTarget } from '../domain/reader';
import type { ReaderSettings } from '../domain/reader-settings';
import type { ChapterWindow } from './chapter-window';
import { ChapterRenderer, type ReaderViewport, type RendererEvents } from './chapter-renderer';

const READING_EDGE_PX = 16;
const POSITION_IDLE_MS = 120;

interface ChapterSlot {
  index: number;
  frame: HTMLIFrameElement;
  renderer: ChapterRenderer;
  ready: boolean;
}

export class ContinuousRenderer implements ReaderViewport {
  private readonly slots = new Map<number, ChapterSlot>();
  private readonly failedNeighbors = new Set<number>();
  private readonly resize: ResizeObserver;
  private active?: ChapterSlot;
  private generation = 0;
  private loadingNeighbors = false;
  private restoring = false;
  private disposed = false;
  private scrollFrame?: number;
  private positionTimer?: number;
  private lastCfi?: string;
  private restoredPosition?: { cfi: string; index: number; offset: number };
  private width: number;

  constructor(
    private readonly scrollport: HTMLElement,
    private readonly book: ReaderBook,
    private readonly events: RendererEvents,
    private readonly settings: ReaderSettings,
    private readonly titleId: string,
    private readonly chapterWindow?: ChapterWindow,
  ) {
    this.width = scrollport.clientWidth;
    this.resize = new ResizeObserver(() => this.reflow());
    this.resize.observe(scrollport);
    scrollport.addEventListener('scroll', this.onScroll, { passive: true });
  }

  async render(target: ReaderTarget, cfi?: string): Promise<boolean> {
    const generation = ++this.generation;
    this.loadingNeighbors = false;
    this.restoring = true;
    this.failedNeighbors.clear();
    this.clearPositionTimer();
    const existing = this.slots.get(target.index);
    const destination = existing?.ready ? existing : undefined;
    this.keepViewport(() => {
      for (const slot of this.slots.values()) {
        if (!slot.ready || (!destination && slot !== this.active)) this.remove(slot);
      }
      this.updateTail();
    });
    try {
      const slot = destination ?? await this.load(target.index);
      if (generation !== this.generation) return false;
      this.active = slot;
      let restored = true;
      try {
        this.moveTo(slot, target, cfi);
      } catch {
        this.moveTo(slot, { index: slot.index, fragment: '' });
        restored = false;
      }
      this.restoring = false;
      this.report();
      return restored;
    } catch (error) {
      if (generation === this.generation) this.failedNeighbors.add(target.index);
      throw error;
    } finally {
      if (generation === this.generation) {
        this.restoring = false;
        void this.fillNeighbors();
      }
    }
  }

  private async load(index: number): Promise<ChapterSlot> {
    const frame = this.scrollport.ownerDocument.createElement('iframe');
    frame.setAttribute('aria-labelledby', this.titleId);
    frame.referrerPolicy = 'no-referrer';
    frame.style.position = 'absolute';
    frame.style.visibility = 'hidden';
    frame.style.height = '1px';
    const renderer = new ChapterRenderer(frame, this.book, this.events, this.settings, true, this.chapterWindow);
    const slot = { index, frame, renderer, ready: false };
    const next = [...this.slots.values()].sort((a, b) => a.index - b.index).find(candidate => candidate.index > index);
    this.slots.set(index, slot);
    this.scrollport.insertBefore(frame, next?.frame ?? null);
    try {
      await renderer.render({ index, fragment: '' });
      this.keepViewport(() => {
        slot.ready = true;
        frame.style.position = '';
        frame.style.visibility = '';
        this.updateTail();
      });
      return slot;
    } catch (error) {
      this.remove(slot);
      throw error;
    }
  }

  private async fillNeighbors(): Promise<void> {
    if (this.loadingNeighbors || this.restoring || !this.active || this.disposed) return;
    const generation = this.generation;
    this.loadingNeighbors = true;
    try {
      while (this.active && generation === this.generation) {
        const index = this.active.index;
        this.keepViewport(() => {
          for (const slot of this.slots.values()) {
            if (Math.abs(slot.index - index) > 1) this.remove(slot);
          }
          this.updateTail();
        });
        const chapter = this.chapterWindow?.current;
        const missing = [index + 1, index - 1].find(neighbor =>
          neighbor >= (chapter?.start.index ?? 0) && neighbor <= (chapter?.last ?? this.book.chapters.length - 1)
          && !this.slots.has(neighbor) && !this.failedNeighbors.has(neighbor));
        if (missing === undefined) return;
        try {
          await this.load(missing);
        } catch {
          if (generation === this.generation) this.failedNeighbors.add(missing);
        }
      }
    } finally {
      if (generation === this.generation) this.loadingNeighbors = false;
    }
  }

  private keepViewport(change: () => void): void {
    // Prepending or unloading a chapter must leave the visible text at the same height.
    const frame = this.active?.frame;
    const top = frame?.getBoundingClientRect().top;
    change();
    if (frame && top !== undefined) this.scrollport.scrollTop += frame.getBoundingClientRect().top - top;
  }

  private updateTail(): void {
    const last = [...this.slots.values()].filter(slot => slot.ready).sort((a, b) => b.index - a.index)[0];
    if (last) this.scrollport.style.setProperty('--jbr-last-chapter-height', `${last.frame.offsetHeight}px`);
    else this.scrollport.style.removeProperty('--jbr-last-chapter-height');
  }

  private moveTo(slot: ChapterSlot, target: ReaderTarget, cfi?: string): void {
    const offset = slot.renderer.offsetWithinChapter(target, cfi);
    if (offset === undefined) throw new Error('invalid-position');
    const top = slot.frame.getBoundingClientRect().top - this.scrollport.getBoundingClientRect().top;
    this.scrollport.scrollTop += top + offset - READING_EDGE_PX;
    this.restoredPosition = cfi ? { cfi, index: slot.index, offset: this.offset(slot) } : undefined;
  }

  private visibleSlot(): ChapterSlot | undefined {
    const edge = this.scrollport.getBoundingClientRect().top + READING_EDGE_PX;
    return [...this.slots.values()].find(slot => {
      if (!slot.ready) return false;
      const rect = slot.frame.getBoundingClientRect();
      return rect.top <= edge && rect.bottom > edge;
    }) ?? this.active;
  }

  private offset(slot: ChapterSlot): number {
    return this.scrollport.getBoundingClientRect().top + READING_EDGE_PX - slot.frame.getBoundingClientRect().top;
  }

  private readonly onScroll = (): void => {
    const view = this.scrollport.ownerDocument.defaultView;
    if (!view || this.scrollFrame !== undefined || this.restoring || this.disposed) return;
    this.scrollFrame = view.requestAnimationFrame(() => {
      this.scrollFrame = undefined;
      if (this.restoring || this.disposed || !this.scrollport.clientWidth) return;
      const visible = this.visibleSlot();
      this.clearPositionTimer();
      if (visible !== this.active) {
        this.report();
      } else {
        this.positionTimer = view.setTimeout(() => {
          this.positionTimer = undefined;
          this.report();
        }, POSITION_IDLE_MS);
      }
      void this.fillNeighbors();
    });
  };

  capture(): string | undefined {
    if (this.restoring) return this.lastCfi;
    const slot = this.visibleSlot();
    if (!slot) return this.lastCfi;
    const offset = this.offset(slot);
    if (this.restoredPosition?.index === slot.index && Math.abs(this.restoredPosition.offset - offset) < 1) {
      return this.restoredPosition.cfi;
    }
    this.restoredPosition = undefined;
    return slot.renderer.capture(offset) ?? this.lastCfi;
  }

  atBookEnd(): boolean {
    const slot = this.visibleSlot();
    if (this.chapterWindow?.current?.stop || this.restoring || !slot?.ready
      || slot.index !== this.book.chapters.length - 1) return false;
    const bottom = this.scrollport.getBoundingClientRect().top + this.scrollport.clientHeight;
    return slot.frame.getBoundingClientRect().bottom <= bottom + 1;
  }

  private report(): void {
    if (this.disposed || !this.scrollport.clientWidth) return;
    this.active = this.visibleSlot();
    const cfi = this.capture();
    this.lastCfi = cfi;
    if (cfi && this.active) this.events.position(cfi, this.active.index);
    this.updateActiveSection();
  }

  updateActiveSection(): void {
    const slot = this.visibleSlot();
    if (slot) slot.renderer.updateActiveSection(this.offset(slot));
  }

  updateTheme(): void {
    for (const slot of this.slots.values()) slot.renderer.updateTheme();
  }

  private reflow(): void {
    if (this.disposed || this.restoring) return;
    const width = this.scrollport.clientWidth;
    if (!width) return;
    if (width !== this.width) {
      this.width = width;
      for (const slot of this.slots.values()) slot.renderer.measureHeight();
      this.updateTail();
      if (this.active && this.lastCfi) {
        try {
          this.moveTo(this.active, { index: this.active.index, fragment: '' }, this.lastCfi);
        } catch {
          this.moveTo(this.active, { index: this.active.index, fragment: '' });
        }
      }
    }
    if (this.active) this.report();
  }

  private remove(slot: ChapterSlot): void {
    if (this.slots.get(slot.index) === slot) this.slots.delete(slot.index);
    slot.renderer.destroy();
    slot.frame.remove();
  }

  private clear(): void {
    this.clearPositionTimer();
    for (const slot of this.slots.values()) this.remove(slot);
    this.active = undefined;
    this.lastCfi = undefined;
    this.restoredPosition = undefined;
    this.scrollport.style.removeProperty('--jbr-last-chapter-height');
    this.scrollport.scrollTop = 0;
  }

  private clearPositionTimer(): void {
    if (this.positionTimer === undefined) return;
    this.scrollport.ownerDocument.defaultView?.clearTimeout(this.positionTimer);
    this.positionTimer = undefined;
  }

  destroy(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.generation++;
    if (this.scrollFrame !== undefined) this.scrollport.ownerDocument.defaultView?.cancelAnimationFrame(this.scrollFrame);
    this.resize.disconnect();
    this.scrollport.removeEventListener('scroll', this.onScroll);
    this.clear();
  }
}
