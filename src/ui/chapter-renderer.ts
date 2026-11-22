import { READER_LINK_ATTRIBUTE, type ReaderBook, type ReaderTarget } from '../domain/reader';
import documentStyles from './reader-document.scss?inline';

const POSITION_CAPTURE_DELAY_MS = 150;
const POSITION_TOP_INSET_PX = 16;
const READER_FRAME_SANDBOX = 'allow-same-origin';

interface RendererEvents {
  position(cfi: string): void;
  target(target: ReaderTarget): void;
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

export class ChapterRenderer {
  private readonly window: Window;
  private readonly resize: ResizeObserver;
  private readonly themeObserver: MutationObserver;
  private renderController?: AbortController;
  private document?: Document;
  private removeDocumentEvents?: () => void;
  private positionTimer?: number;
  private resizeFrame?: number;
  private lastCfi?: string;
  private chapterIndex = 0;
  private layingOut = false;
  private disposed = false;

  constructor(
    private readonly frame: HTMLIFrameElement,
    private readonly book: ReaderBook,
    private readonly events: RendererEvents,
  ) {
    const window = frame.ownerDocument.defaultView;
    if (!window) throw new Error('missing-window');
    this.window = window;
    frame.setAttribute('sandbox', READER_FRAME_SANDBOX);
    this.resize = new ResizeObserver(() => this.reflow());
    this.resize.observe(frame);
    this.themeObserver = new MutationObserver(() => this.updateTheme());
    for (const element of [frame.ownerDocument.documentElement, frame.ownerDocument.body]) {
      this.themeObserver.observe(element, { attributes: true, attributeFilter: ['class', 'style'] });
    }
  }

  async render(target: ReaderTarget, cfi?: string): Promise<boolean> {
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
      const style = document.createElement('style');
      style.textContent = documentStyles;
      document.head.append(style);
      this.updateTheme();
      await abortable(document.fonts.ready, signal);
      await abortable(Promise.all(Array.from(document.images, image => image.decode().catch(() => {}))), signal);
      await abortable(nextFrame(this.window).then(() => nextFrame(this.window)), signal);
      let restored = true;
      if (cfi) {
        try {
          this.restore(cfi);
        } catch {
          restored = false;
          document.defaultView?.scrollTo(0, 0);
        }
      } else if (target.fragment) {
        document.getElementById(target.fragment)?.scrollIntoView();
      } else {
        document.defaultView?.scrollTo(0, 0);
      }
      this.bindDocument(document);
      await abortable(nextFrame(this.window), signal);
      this.layingOut = false;
      this.reportPosition();
      return restored;
    } finally {
      if (this.renderController === controller && !this.disposed) this.layingOut = false;
    }
  }

  private bindDocument(document: Document): void {
    const view = document.defaultView;
    const scroll = () => {
      if (this.layingOut) return;
      this.clearPositionTimer();
      this.positionTimer = this.window.setTimeout(() => this.reportPosition(), POSITION_CAPTURE_DELAY_MS);
    };
    const activate = (event: Event) => {
      const element = event.target as Element | null;
      const anchor = element?.closest?.(`[${READER_LINK_ATTRIBUTE}]`);
      const href = anchor?.getAttribute(READER_LINK_ATTRIBUTE);
      if (!href) return;
      if (event.type === 'keydown' && (event as KeyboardEvent).key !== 'Enter') return;
      event.preventDefault();
      this.events.target(this.book.target(href, this.chapterIndex));
    };
    view?.addEventListener('scroll', scroll, { passive: true });
    document.addEventListener('click', activate);
    document.addEventListener('keydown', activate);
    this.removeDocumentEvents = () => {
      view?.removeEventListener('scroll', scroll);
      document.removeEventListener('click', activate);
      document.removeEventListener('keydown', activate);
    };
  }

  capture(): string | undefined {
    this.clearPositionTimer();
    const document = this.document;
    if (!document || this.layingOut || this.disposed) return this.lastCfi;
    const body = document.body;
    const view = document.defaultView;
    if (!view) return this.lastCfi;
    const bodyBox = body.getBoundingClientRect();
    const x = Math.max(1, Math.min(view.innerWidth - 1,
      bodyBox.left + parseFloat(view.getComputedStyle(body).paddingLeft) + 4));
    const caretDocument = document as Document & {
      caretPositionFromPoint?(x: number, y: number): {
        offsetNode: Node;
        offset: number;
      } | null;
      caretRangeFromPoint?(x: number, y: number): Range | null;
    };
    const caret = caretDocument.caretPositionFromPoint?.(x, POSITION_TOP_INSET_PX);
    let range: Range | null | undefined;
    if (caret) {
      range = document.createRange();
      range.setStart(caret.offsetNode, caret.offset);
      range.collapse(true);
    } else {
      range = caretDocument.caretRangeFromPoint?.(x, POSITION_TOP_INSET_PX);
    }
    if (!range || !body.contains(range.startContainer)) {
      range = document.createRange();
      range.selectNodeContents(body);
      range.collapse(true);
    }
    this.lastCfi = this.book.cfi(range, this.chapterIndex);
    return this.lastCfi;
  }

  private reportPosition(): void {
    const cfi = this.capture();
    if (cfi) this.events.position(cfi);
  }

  private restore(cfi: string): void {
    const document = this.document;
    if (!document || this.book.indexFromCfi(cfi) !== this.chapterIndex) throw new Error('invalid-position');
    const range = this.book.range(cfi, document);
    const rect = range.getClientRects()[0]
      ?? range.startContainer.parentElement?.getBoundingClientRect();
    if (!rect) throw new Error('invalid-position');
    const view = document.defaultView;
    view?.scrollTo(0, view.scrollY + rect.top - POSITION_TOP_INSET_PX);
    this.lastCfi = cfi;
  }

  private reflow(): void {
    if (this.disposed || this.layingOut || !this.document || !this.lastCfi) return;
    if (this.resizeFrame !== undefined) this.window.cancelAnimationFrame(this.resizeFrame);
    this.resizeFrame = this.window.requestAnimationFrame(() => {
      this.resizeFrame = undefined;
      if (!this.lastCfi || this.layingOut) return;
      try {
        this.restore(this.lastCfi);
      } catch {
        this.reportPosition();
      }
    });
  }

  updateTheme(): void {
    if (!this.document) return;
    const theme = this.window.getComputedStyle(this.frame);
    const root = this.document.documentElement;
    for (const [name, property] of [
      ['background', '--jbr-background'], ['text', '--jbr-text'], ['accent', '--jbr-accent'],
    ] as const) root.style.setProperty(`--jbr-reader-${name}`, theme.getPropertyValue(property).trim());
    root.style.setProperty('--jbr-reader-font', theme.getPropertyValue('--font-text').trim() || 'Georgia, serif');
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
    this.resize.disconnect();
    this.themeObserver.disconnect();
    this.removeDocumentEvents?.();
    this.document = undefined;
    this.frame.removeAttribute('srcdoc');
  }
}
