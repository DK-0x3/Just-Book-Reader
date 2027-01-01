import { READER_LINK_ATTRIBUTE, type ReaderBook, type ReaderTarget } from '../domain/reader';
import type { ReaderSettings } from '../domain/reader-settings';
import documentStyles from './reader-document.scss?inline';
import { findAnchor, type ChapterWindow } from './chapter-window';
import { bindReaderTaps } from './reader-tap';

const POSITION_CAPTURE_DELAY_MS = 150;
const POSITION_TOP_INSET_PX = 16;
const READER_FRAME_SANDBOX = 'allow-same-origin';

export interface RendererEvents {
  position(cfi: string, chapter: number): void;
  target(target: ReaderTarget): void;
  activeSection(index: number | undefined): void;
  keydown(event: KeyboardEvent): void;
  pointerMove(event: PointerEvent): void;
  tap?(x: number, y: number): void;
  page?(page: number, count: number): void;
}

export interface ReaderViewport {
  render(target: ReaderTarget, cfi?: string, end?: boolean): Promise<boolean>;
  capture(): string | undefined;
  atBookEnd(): boolean;
  updateTheme(): void;
  updateActiveSection(): void;
  destroy(): void;
  turnPage?(direction: -1 | 1): boolean;
}

const readerFontFamilies: Record<ReaderSettings['font'], string> = {
  default: '',
  serif: 'Georgia, serif',
  sans: 'system-ui, sans-serif',
  mono: 'ui-monospace, monospace',
};

export function readerHostStyle(settings: ReaderSettings, mobile: boolean) {
  if (mobile) return undefined;
  const { textWidth, margin, font, fontSize } = settings;
  return {
    fontFamily: readerFontFamilies[font] || 'var(--font-text, Georgia, serif)',
    fontSize: `${fontSize}px`,
    maxWidth: `calc(${textWidth}ch + ${2 * margin}px)`,
    marginInline: 'auto',
  };
}

interface SectionAnchor {
  tocIndex: number;
  element: HTMLElement;
}

interface TocAnchor {
  tocIndex: number;
  fragment: string;
}

const bookAnchors = new WeakMap<ReaderBook, ReadonlyMap<number, readonly TocAnchor[]>>();

function indexBookAnchors(book: ReaderBook): ReadonlyMap<number, readonly TocAnchor[]> {
  const cached = bookAnchors.get(book);
  if (cached) return cached;
  const byChapter = new Map<number, TocAnchor[]>();
  book.toc.forEach((entry, tocIndex) => {
    const { index, fragment } = book.target(entry.href);
    const sections = byChapter.get(index) ?? [];
    sections.push({ tocIndex, fragment });
    byChapter.set(index, sections);
  });
  bookAnchors.set(book, byChapter);
  return byChapter;
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

function nextFrame(window: Window): Promise<void> {
  return new Promise(resolve => window.requestAnimationFrame(() => resolve()));
}

export class ChapterRenderer implements ReaderViewport {
  private readonly window: Window;
  private readonly resize?: ResizeObserver;
  private readonly themeObserver: MutationObserver;
  private renderController?: AbortController;
  private document?: Document;
  private removeDocumentEvents?: () => void;
  private positionTimer?: number;
  private resizeFrame?: number;
  private lastCfi?: string;
  private restoredPosition?: { cfi: string; x: number; y: number };
  private chapterIndex = 0;
  private sectionAnchors: SectionAnchor[] = [];
  private chapterTocIndex?: number;
  private requestedSection?: { tocIndex: number; x: number; y: number };
  private layingOut = false;
  private disposed = false;

  constructor(
    private readonly frame: HTMLIFrameElement,
    private readonly book: ReaderBook,
    private readonly events: RendererEvents,
    private readonly settings: ReaderSettings,
    private readonly embedded = false,
    private readonly chapterWindow?: ChapterWindow,
  ) {
    const window = frame.ownerDocument.defaultView;
    if (!window) throw new Error('missing-window');
    this.window = window;
    frame.setAttribute('sandbox', READER_FRAME_SANDBOX);
    if (!embedded) {
      this.resize = new ResizeObserver(() => this.reflow());
      this.resize.observe(frame);
    }
    this.themeObserver = new MutationObserver(() => this.updateTheme());
    for (const element of [frame.ownerDocument.documentElement, frame.ownerDocument.body]) {
      this.themeObserver.observe(element, { attributes: true, attributeFilter: ['class', 'style'] });
    }
  }

  async render(target: ReaderTarget, cfi?: string, end = false): Promise<boolean> {
    this.renderController?.abort();
    const controller = this.renderController = new AbortController();
    const signal = controller.signal;
    this.clearPositionTimer();
    this.layingOut = true;
    try {
      const html = await abortable(this.book.chapter(target.index), signal);
      const previousDocument = this.frame.contentDocument;
      const loaded = new Promise<Document>((resolve, reject) => {
        const cleanup = () => {
          this.frame.removeEventListener('load', load);
          signal.removeEventListener('abort', abort);
        };
        const load = () => {
          const document = this.frame.contentDocument;
          if (document && (document === previousDocument || document.URL === 'about:blank')) return;
          cleanup();
          if (!document?.head?.querySelector('meta[http-equiv="Content-Security-Policy"]')) {
            reject(new Error('invalid-chapter'));
            return;
          }
          resolve(document);
        };
        const abort = () => {
          cleanup();
          reject(signal.reason);
        };
        this.frame.addEventListener('load', load);
        signal.addEventListener('abort', abort, { once: true });
      });
      this.frame.srcdoc = html;
      const document = await loaded;
      this.removeDocumentEvents?.();
      this.document = document;
      this.chapterIndex = target.index;
      this.restoredPosition = undefined;
      this.chapterWindow?.prepare(this.book, document, target.index);
      if (!this.chapterWindow) this.indexSectionAnchors(document);
      document.documentElement.dataset.jbrFlow = this.embedded ? 'embedded' : this.settings.navigation;
      if (this.events.tap) document.documentElement.dataset.jbrMobile = '';
      const style = document.createElement('style');
      style.textContent = documentStyles;
      document.head.append(style);
      this.updateTheme();
      await abortable(document.fonts.ready, signal);
      await abortable(Promise.all(Array.from(document.images, image => image.decode().catch(() => {}))), signal);
      await abortable(nextFrame(this.window).then(() => nextFrame(this.window)), signal);
      if (!this.frame.clientWidth) await this.waitForLayout(signal);
      let restored = true;
      if (this.embedded) {
        this.measureHeight();
      } else if (cfi) {
        try {
          this.restore(cfi);
        } catch {
          restored = false;
          document.defaultView?.scrollTo(0, 0);
        }
      } else if (end && this.settings.navigation === 'pages') {
        this.scrollToPage(this.pageState().count - 1);
      } else if (target.fragment) {
        this.scrollToFragment(target.fragment);
      } else {
        document.defaultView?.scrollTo(0, 0);
      }
      this.bindDocument(document);
      await abortable(nextFrame(this.window), signal);
      this.layingOut = false;
      if (!this.embedded) this.reportPosition();
      return restored;
    } finally {
      if (this.renderController === controller && !this.disposed) this.layingOut = false;
    }
  }

  private async waitForLayout(signal: AbortSignal): Promise<void> {
    let observer: ResizeObserver | undefined;
    try {
      await abortable(new Promise<void>(resolve => {
        observer = new ResizeObserver(() => {
          if (this.frame.clientWidth) resolve();
        });
        observer.observe(this.frame);
      }), signal);
    } finally {
      observer?.disconnect();
    }
  }

  measureHeight(): void {
    if (!this.document) return;
    const height = Math.ceil(this.document.body.getBoundingClientRect().height);
    this.frame.style.height = `${Math.max(height, 1)}px`;
  }

  private bindDocument(document: Document): void {
    const scrollView = this.embedded ? undefined : document.defaultView;
    const scroll = () => {
      if (this.layingOut) return;
      this.clearPositionTimer();
      this.positionTimer = this.window.setTimeout(() => this.reportPosition(), POSITION_CAPTURE_DELAY_MS);
    };
    const activate = (event: MouseEvent | KeyboardEvent) => {
      const element = event.target as Element | null;
      const anchor = element?.closest?.(`[${READER_LINK_ATTRIBUTE}]`);
      const href = anchor?.getAttribute(READER_LINK_ATTRIBUTE);
      if (!href) return;
      event.preventDefault();
      this.events.target(this.book.target(href, this.chapterIndex));
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Enter') activate(event);
      if (!event.defaultPrevented) this.events.keydown(event);
    };
    const blockScroll = (event: Event) => event.preventDefault();
    const pointerMove = (event: PointerEvent) => this.events.pointerMove(event);
    const paged = this.settings.navigation === 'pages';
    const tap = this.events.tap;
    const removeTaps = tap && bindReaderTaps(document.documentElement, (x, y) => {
      const bounds = this.frame.getBoundingClientRect();
      tap(bounds.left + x, bounds.top + y);
    });
    scrollView?.addEventListener('scroll', scroll, { passive: true });
    document.addEventListener('click', activate);
    document.addEventListener('keydown', keydown);
    if (paged) {
      document.addEventListener('wheel', blockScroll, { passive: false });
      document.addEventListener('touchmove', blockScroll, { passive: false });
      document.addEventListener('pointermove', pointerMove, { passive: true });
    }
    this.removeDocumentEvents = () => {
      removeTaps?.();
      scrollView?.removeEventListener('scroll', scroll);
      document.removeEventListener('click', activate);
      document.removeEventListener('keydown', keydown);
      if (paged) {
        document.removeEventListener('wheel', blockScroll);
        document.removeEventListener('touchmove', blockScroll);
        document.removeEventListener('pointermove', pointerMove);
      }
    };
  }

  private indexSectionAnchors(document: Document): void {
    const sections = indexBookAnchors(this.book).get(this.chapterIndex) ?? [];
    this.chapterTocIndex = sections.find(section => !section.fragment)?.tocIndex ?? sections[0]?.tocIndex;
    this.requestedSection = undefined;
    this.sectionAnchors = sections.flatMap(({ tocIndex, fragment }) => {
      const element = fragment ? findAnchor(document, fragment) : undefined;
      return element ? [{ tocIndex, element }] : [];
    });
  }

  private scrollToFragment(fragment: string): void {
    const document = this.document;
    const view = document?.defaultView;
    if (!document || !view) return;
    const anchor = findAnchor(document, fragment);
    if (!anchor) return;
    this.scrollToRect(anchor.getBoundingClientRect());
    const section = this.sectionAnchors.find(section => section.element === anchor);
    if (section) this.requestedSection = { tocIndex: section.tocIndex, x: view.scrollX, y: view.scrollY };
  }

  updateActiveSection(top = POSITION_TOP_INSET_PX): void {
    if (this.chapterWindow) return;
    const document = this.document;
    const view = document?.defaultView;
    if (!document || !view || this.layingOut) return;
    // A selected anchor can stay below the top edge when scrolling reaches the end.
    if (this.requestedSection?.x === view.scrollX && this.requestedSection.y === view.scrollY) {
      this.events.activeSection(this.requestedSection.tocIndex);
      return;
    }
    this.requestedSection = undefined;

    const scrollEnd = (document.scrollingElement?.scrollHeight ?? 0) - view.innerHeight;
    const atBottom = !this.embedded && scrollEnd > 0 && view.scrollY >= scrollEnd - 1;
    const cutoff = atBottom ? view.innerHeight : top + 1;
    let activeIndex = this.chapterTocIndex;
    let closestTop = -Infinity;
    let closestPage = -Infinity;
    const currentPage = this.settings.navigation === 'pages' ? this.pageState().page : undefined;
    for (const { tocIndex, element } of this.sectionAnchors) {
      const rect = element.getClientRects()[0];
      if (!rect) continue;
      if (currentPage !== undefined) {
        const anchorPage = Math.floor((view.scrollX + rect.left + 1) / view.innerWidth);
        if (anchorPage > currentPage || anchorPage < closestPage) continue;
        if (anchorPage === currentPage && rect.top > this.settings.margin + this.settings.fontSize) continue;
        if (anchorPage === closestPage && rect.top < closestTop) continue;
        closestPage = anchorPage;
      } else if (rect.top > cutoff || rect.top < closestTop) continue;
      activeIndex = tocIndex;
      closestTop = rect.top;
    }
    this.events.activeSection(activeIndex);
  }

  capture(top = POSITION_TOP_INSET_PX): string | undefined {
    this.clearPositionTimer();
    const document = this.document;
    if (!document || this.layingOut || this.disposed) return this.lastCfi;
    const body = document.body;
    const view = document.defaultView;
    if (!view) return this.lastCfi;
    if (this.restoredPosition?.x === view.scrollX && this.restoredPosition.y === view.scrollY) {
      return this.restoredPosition.cfi;
    }
    this.restoredPosition = undefined;
    const paged = this.settings.navigation === 'pages';
    const padding = parseFloat(view.getComputedStyle(body).paddingLeft);
    const contentLeft = paged ? 0 : body.getBoundingClientRect().left;
    const x = Math.max(1, Math.min(view.innerWidth - 1, contentLeft + padding + 4));
    const y = Math.max(0, Math.min(view.innerHeight - 1, paged ? this.settings.margin + 4 : top));
    const caretDocument = document as Document & {
      caretPositionFromPoint?(x: number, y: number): {
        offsetNode: Node;
        offset: number;
      } | null;
      caretRangeFromPoint?(x: number, y: number): Range | null;
    };
    const caret = caretDocument.caretPositionFromPoint?.(x, y);
    let range: Range | null | undefined;
    if (caret) {
      range = document.createRange();
      range.setStart(caret.offsetNode, caret.offset);
      range.collapse(true);
    } else {
      range = caretDocument.caretRangeFromPoint?.(x, y);
    }
    const start = this.chapterWindow?.current?.start;
    const boundary = start?.index === this.chapterIndex && start.fragment
      ? findAnchor(document, start.fragment) : undefined;
    if (!range || !body.contains(range.startContainer)
      || (boundary && (boundary.compareDocumentPosition(range.startContainer) & Node.DOCUMENT_POSITION_PRECEDING))) {
      range = document.createRange();
      range.selectNodeContents(boundary ?? body);
      range.collapse(true);
    }
    this.lastCfi = this.book.cfi(range, this.chapterIndex);
    return this.lastCfi;
  }

  atBookEnd(): boolean {
    const view = this.document?.defaultView;
    if (!view || this.layingOut || this.chapterWindow?.current?.stop
      || this.chapterIndex !== this.book.chapters.length - 1) return false;
    if (this.settings.navigation === 'pages') {
      const { page, count } = this.pageState();
      return page === count - 1;
    }
    const bottom = (this.document?.scrollingElement?.scrollHeight ?? 0) - view.innerHeight;
    return view.scrollY >= bottom - 1;
  }

  private reportPosition(): void {
    if (!this.frame.clientWidth) return;
    const cfi = this.capture();
    if (cfi) this.events.position(cfi, this.chapterIndex);
    if (this.settings.navigation === 'pages') {
      const { page, count } = this.pageState();
      this.events.page?.(page, count);
    }
    this.updateActiveSection();
  }

  private restore(cfi: string): void {
    const document = this.document;
    if (!document || this.book.indexFromCfi(cfi) !== this.chapterIndex) throw new Error('invalid-position');
    const rect = this.cfiRect(cfi, document);
    if (!rect) throw new Error('invalid-position');
    this.scrollToRect(rect);
    this.lastCfi = cfi;
    const view = document.defaultView;
    if (view) this.restoredPosition = { cfi, x: view.scrollX, y: view.scrollY };
  }

  private cfiRect(cfi: string, document: Document): DOMRect | undefined {
    const range = this.book.range(cfi, document);
    return range.getClientRects()[0] ?? range.startContainer.parentElement?.getBoundingClientRect();
  }

  offsetWithinChapter(target: ReaderTarget, cfi?: string): number | undefined {
    const document = this.document;
    if (!document) return undefined;
    if (cfi) return this.cfiRect(cfi, document)?.top;
    return findAnchor(document, target.fragment)?.getBoundingClientRect().top ?? 0;
  }

  private scrollToRect(rect: DOMRect): void {
    const view = this.document?.defaultView;
    if (!view) return;
    if (this.settings.navigation === 'pages') {
      this.scrollToPage(Math.floor((view.scrollX + rect.left + 1) / view.innerWidth));
    } else {
      view.scrollTo(0, view.scrollY + rect.top - POSITION_TOP_INSET_PX);
    }
  }

  private pageState(): { page: number; count: number } {
    const view = this.document?.defaultView;
    const width = view?.innerWidth || 1;
    const scrollWidth = this.document?.scrollingElement?.scrollWidth ?? width;
    return { page: Math.round((view?.scrollX ?? 0) / width), count: Math.max(1, Math.ceil((scrollWidth - 1) / width)) };
  }

  private scrollToPage(page: number): void {
    const view = this.document?.defaultView;
    if (view) view.scrollTo(Math.max(page, 0) * view.innerWidth, 0);
  }

  turnPage(direction: -1 | 1): boolean {
    const { page, count } = this.pageState();
    const next = page + direction;
    if (next < 0 || next >= count) return false;
    this.scrollToPage(next);
    this.reportPosition();
    return true;
  }

  private reflow(): void {
    if (this.disposed || this.layingOut || !this.document || !this.lastCfi) return;
    if (this.resizeFrame !== undefined) this.window.cancelAnimationFrame(this.resizeFrame);
    this.resizeFrame = this.window.requestAnimationFrame(() => {
      this.resizeFrame = undefined;
      if (!this.lastCfi || this.layingOut || !this.frame.clientWidth) return;
      try {
        this.restore(this.lastCfi);
      } catch {
        this.lastCfi = undefined;
      }
      this.reportPosition();
    });
  }

  updateTheme(): void {
    if (!this.document) return;
    const theme = this.window.getComputedStyle(this.frame);
    const root = this.document.documentElement;
    for (const [name, property] of [
      ['background', '--jbr-background'], ['text', '--jbr-text'], ['accent', '--jbr-accent'],
    ] as const) root.style.setProperty(`--jbr-reader-${name}`, theme.getPropertyValue(property).trim());
    const font = readerFontFamilies[this.settings.font] || theme.getPropertyValue('--font-text').trim() || 'Georgia, serif';
    root.style.setProperty('--jbr-reader-font', font);
    root.style.setProperty('--jbr-reader-size', `${this.settings.fontSize}px`);
    root.style.setProperty('--jbr-reader-line-height', String(this.settings.lineHeight));
    root.style.setProperty('--jbr-reader-margin', `${this.settings.margin}px`);
    root.style.setProperty('--jbr-reader-alignment', this.settings.alignment);
    root.style.setProperty('--jbr-reader-scheme', theme.colorScheme);
  }

  private clearPositionTimer(): void {
    if (this.positionTimer !== undefined) this.window.clearTimeout(this.positionTimer);
    this.positionTimer = undefined;
  }

  destroy(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.renderController?.abort();
    this.clearPositionTimer();
    if (this.resizeFrame !== undefined) this.window.cancelAnimationFrame(this.resizeFrame);
    this.resize?.disconnect();
    this.themeObserver.disconnect();
    this.removeDocumentEvents?.();
    this.document = undefined;
    this.sectionAnchors = [];
    this.frame.removeAttribute('srcdoc');
  }
}
