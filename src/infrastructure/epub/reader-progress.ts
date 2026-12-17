import type { EpubCFI } from 'epubjs';
import { MAX_CFI_LENGTH, type ReadingProgress } from '../../domain/reader';

const CHARS_PER_ANCHOR = 256;
const CHARS_PER_PAGE = 1_500;
const MAX_PROGRESS_ANCHORS = 100_000;
const MAX_INDEX_ENTRIES = 200_000;
const MAX_INDEX_KEY_CHARS = 4 * 1024 * 1024;
const NON_READING_ELEMENTS = new Set(['style', 'title', 'desc', 'template']);

interface TextRun {
  readonly offset: number;
  readonly length: number;
}

interface CfiPath {
  readonly steps: readonly ({
    readonly type: 'text' | 'element';
    readonly index: number;
  } | undefined)[];
  readonly terminal: { readonly offset: number | null };
}

function cfiStep(type: 'text' | 'element', index: number): number {
  return type === 'element' ? (index + 1) * 2 : index * 2 + 1;
}

/** Keeps text offsets in document order without retaining detached documents or ranges. */
export class ReadingProgressIndex {
  private readonly chapters: Map<string, TextRun>[] = [];
  private textLength = 0;
  private anchors = 0;
  private entries = 0;
  private keyChars = 0;

  addChapter(body: Element): void {
    let bodyIndex = 0;
    for (let sibling = body.previousSibling; sibling; sibling = sibling.previousSibling) {
      if (sibling.nodeType === 1) bodyIndex++;
    }
    const offsets = new Map<string, TextRun>();
    this.addRun(offsets, '', 0);
    this.indexElement(body, `/${cfiStep('element', bodyIndex)}`, offsets);
    this.chapters.push(offsets);
  }

  private addRun(offsets: Map<string, TextRun>, path: string, length: number): void {
    this.anchors += Math.ceil(length / CHARS_PER_ANCHOR);
    this.entries++;
    this.keyChars += path.length;
    if (this.anchors > MAX_PROGRESS_ANCHORS || this.entries > MAX_INDEX_ENTRIES
        || this.keyChars > MAX_INDEX_KEY_CHARS || path.length > MAX_CFI_LENGTH) {
      throw new Error('progress-too-large');
    }
    offsets.set(path, { offset: this.textLength, length });
    this.textLength += length;
  }

  private indexElement(element: Element, path: string, offsets: Map<string, TextRun>): void {
    this.addRun(offsets, path, 0);
    if (NON_READING_ELEMENTS.has(element.localName.toLowerCase())) return;
    let elementIndex = 0;
    let textIndex = 0;
    // epub.js numbers element and text siblings separately. Visit them together to keep document order.
    for (let node = element.firstChild; node; node = node.nextSibling) {
      if (node.nodeType === 1) {
        this.indexElement(node as Element, `${path}/${cfiStep('element', elementIndex++)}`, offsets);
      } else if (node.nodeType === 3) {
        const value = node.nodeValue ?? '';
        this.addRun(offsets, `${path}/${cfiStep('text', textIndex++)}`, value.trim() ? value.length : 0);
      }
    }
  }

  progress(cfi: EpubCFI, atEnd: boolean): ReadingProgress | undefined {
    const chapter = this.chapters[cfi.spinePos];
    if (!chapter || !this.textLength) return undefined;
    cfi.collapse(true);
    // The pinned epub.js version exposes the parsed path without a declaration for it.
    const { steps, terminal } = (cfi as EpubCFI & { path: CfiPath }).path;
    let path = '';
    for (const step of steps) {
      if (!step || !Number.isSafeInteger(step.index) || step.index < 0) return undefined;
      path += `/${cfiStep(step.type, step.index)}`;
    }
    const text = chapter.get(path);
    let offset = 0;
    if (text) {
      const character = Math.max(0, Math.min(terminal.offset ?? 0, text.length - 1));
      offset = text.offset + Math.floor(character / CHARS_PER_ANCHOR) * CHARS_PER_ANCHOR;
    } else {
      // An element boundary may have a CFI for a text child that does not exist.
      while (path && !chapter.has(path)) path = path.slice(0, path.lastIndexOf('/'));
      offset = chapter.get(path)?.offset ?? 0;
    }
    const total = Math.ceil(this.textLength / CHARS_PER_PAGE);
    if (atEnd && cfi.spinePos === this.chapters.length - 1) return { percent: 100, page: total, total };
    return {
      percent: Math.min(99, Math.round(offset / this.textLength * 100)),
      page: Math.min(total, Math.floor(offset / CHARS_PER_PAGE) + 1),
      total,
    };
  }
}
