import { Book as EpubBook, EpubCFI, type NavItem } from 'epubjs';
import type Section from 'epubjs/types/section';
import {
  MAX_CFI_LENGTH,
  READER_LINK_ATTRIBUTE,
  type Chapter,
  type LogicalChapter,
  type ReaderBook,
  type ReaderTarget,
  type ReadingProgress,
  type TocEntry,
} from '../../domain/reader';
import { logicalChapters, spineChapters } from './logical-chapters';
import { ReaderArchive } from './reader-archive';
import { MAX_TOC_DEPTH } from './reader-policy';
import { ReadingProgressIndex } from './reader-progress';

export class ReaderEngine implements ReaderBook {
  private chapterList: Chapter[] = [];
  private tocList: TocEntry[] = [];
  private sections: Section[] = [];
  private readonly chapterIndices = new Map<string, number>();
  private bookTitle = '';
  private disposed = false;
  private chapterQueue: Promise<void> = Promise.resolve();
  private progressIndex?: ReadingProgressIndex;
  private chapterPlan?: Promise<readonly LogicalChapter[]>;
  private progressJob?: Promise<void>;
  private readonly abort = () => this.destroy();

  private constructor(
    private readonly book: EpubBook,
    private readonly archive: ReaderArchive,
    private readonly signal: AbortSignal,
  ) {}

  get chapters(): readonly Chapter[] {
    return this.chapterList;
  }

  get toc(): readonly TocEntry[] {
    return this.tocList;
  }

  get title(): string {
    return this.bookTitle;
  }

  static async open(data: ArrayBuffer, signal: AbortSignal): Promise<ReaderEngine> {
    const archive = await ReaderArchive.open(data, signal);
    let book: EpubBook;
    try {
      book = new EpubBook({ replacements: 'none', requestMethod: archive.request });
    } catch (error) {
      archive.destroy();
      throw error;
    }
    const reader = new ReaderEngine(book, archive, signal);
    const loadNavigation = book.loadNavigation.bind(book);
    // epub.js otherwise leaves ready pending when its navigation parser rejects.
    book.loadNavigation = input => loadNavigation(input).catch(() => loadNavigation({
      ...input, navPath: undefined, ncxPath: undefined,
    } as unknown as XMLDocument));
    try {
      await book.open(archive.packageUrl, 'opf');
      await book.ready;
      reader.check();
      reader.bookTitle = (await book.loaded.metadata).title;
      book.spine.each((section: Section) => {
        if (section.properties.includes('rendition:layout-pre-paginated')) throw new Error('fixed-layout');
        reader.sections.push(section);
        const path = new URL(section.url).pathname;
        if (!reader.chapterIndices.has(path)) reader.chapterIndices.set(path, section.index);
        reader.chapterList.push({ index: section.index, href: section.href, label: `${section.index + 1}` });
      });
      if (!reader.sections.length) throw new Error('empty-spine');
      const navBase = book.resolve(book.packaging.navPath || book.packaging.ncxPath || '');
      const chapterLabels = new Map<number, string>();
      const flatten = (entries: readonly NavItem[], depth = 0): void => {
        if (depth > MAX_TOC_DEPTH) return;
        for (const entry of entries) {
          try {
            const href = archive.resolve(entry.href, navBase);
            const target = reader.target(href);
            const label = entry.label.trim() || entry.href;
            reader.tocList.push({ href, label, depth });
            if (!chapterLabels.has(target.index)) chapterLabels.set(target.index, label);
          } catch {
            reader.check();
          }
          if (entry.subitems) flatten(entry.subitems, depth + 1);
        }
      };
      flatten(book.navigation.toc);
      reader.chapterList = reader.chapterList.map(chapter => ({
        ...chapter,
        label: chapterLabels.get(chapter.index) ?? chapter.label,
      }));
      if (!reader.tocList.length) {
        reader.tocList = reader.chapterList.map(chapter => ({
          href: reader.section(chapter.index).url, label: chapter.label, depth: 0,
        }));
      }
      book.spine.hooks.content.register((document: Document) => {
        for (const base of Array.from(document.getElementsByTagNameNS('*', 'base'))) {
          base.parentNode?.removeChild(base);
        }
        for (const link of Array.from(document.getElementsByTagNameNS('*', 'a'))) {
          const href = link.getAttribute('href')
            || link.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
          for (const attribute of Array.from(link.attributes)) {
            if (attribute.localName.toLowerCase() === 'href') link.removeAttributeNode(attribute);
          }
          if (!href) continue;
          try {
            reader.target(href);
            link.setAttribute(READER_LINK_ATTRIBUTE, href);
            link.setAttribute('role', 'link');
            link.setAttribute('tabindex', '0');
          } catch {
            reader.check();
          }
        }
      });
      signal.addEventListener('abort', reader.abort, { once: true });
      reader.check();
      return reader;
    } catch (error) {
      reader.destroy();
      throw error;
    }
  }

  private check(): void {
    this.signal.throwIfAborted();
    if (this.disposed) throw new Error('reader-closed');
  }

  private section(index: number): Section {
    this.check();
    const section = Number.isInteger(index) ? this.sections[index] : undefined;
    if (!section) throw new Error('missing-chapter');
    return section;
  }

  chapter(index: number): Promise<string> {
    const loading = this.chapterQueue.then(async () => {
      const section = this.section(index);
      try {
        const html = await section.render(this.archive.requestChapter);
        this.check();
        return html;
      } finally {
        section.unload();
      }
    });
    this.chapterQueue = loading.then(() => {}, () => {});
    return loading;
  }

  logicalChapters(): Promise<readonly LogicalChapter[]> {
    this.check();
    return this.chapterPlan ??= logicalChapters(this, index => {
      this.check();
      return this.archive.requestIndexBody(this.section(index).url, 'navigation');
    }).catch(() => {
      this.check();
      return spineChapters(this.chapters);
    });
  }

  indexProgress(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    return this.progressJob ??= this.buildProgressIndex().catch(() => {
      // Reading remains available if a detached chapter cannot be indexed.
    });
  }

  private async buildProgressIndex(): Promise<void> {
    const index = new ReadingProgressIndex();
    for (const section of this.sections) {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      this.check();
      index.addChapter(await this.archive.requestIndexBody(section.url));
    }
    this.check();
    this.progressIndex = index;
  }

  progress(cfi: string, atEnd = false): ReadingProgress | undefined {
    if (!this.progressIndex) return undefined;
    try {
      return this.progressIndex.progress(this.parsePosition(cfi), atEnd);
    } catch {
      return undefined;
    }
  }

  target(href: string, current = 0): ReaderTarget {
    const resolved = new URL(this.archive.resolve(href, this.section(current).url));
    const index = this.chapterIndices.get(resolved.pathname);
    if (index === undefined) throw new Error('missing-chapter');
    return { index, fragment: decodeURIComponent(resolved.hash.slice(1)) };
  }

  indexFromCfi(cfi: string): number {
    return this.parsePosition(cfi).spinePos;
  }

  private parsePosition(cfi: string): EpubCFI {
    this.check();
    try {
      if (typeof cfi !== 'string' || cfi.length > MAX_CFI_LENGTH || !new EpubCFI().isCfiString(cfi)) {
        throw new Error('invalid-position');
      }
      const position = new EpubCFI(cfi);
      this.section(position.spinePos);
      return position;
    } catch {
      throw new Error('invalid-position');
    }
  }

  cfi(range: Range, index: number): string {
    return new EpubCFI(range, this.section(index).cfiBase).toString();
  }

  range(cfi: string, document: Document): Range {
    const range = this.parsePosition(cfi).toRange(document);
    if (!range) throw new Error('invalid-position');
    return range;
  }

  destroy(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.signal.removeEventListener('abort', this.abort);
    this.archive.destroy();
    this.book.destroy();
    this.chapterPlan = undefined;
    this.progressIndex = undefined;
    this.chapterIndices.clear();
    this.sections = [];
    this.chapterList = [];
    this.tocList = [];
  }
}
