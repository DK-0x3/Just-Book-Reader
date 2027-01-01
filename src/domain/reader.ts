import type { BookFile } from './library';

export const MAX_CFI_LENGTH = 4_096;
export const READER_LINK_ATTRIBUTE = 'data-jbr-target';

export interface ReadingPosition {
  readonly fingerprint: string;
  readonly cfi: string;
  readonly progress?: number;
  readonly fileSize?: number;
  readonly fileMtime?: number;
}

export interface ReadingStore {
  loadAll(): Promise<ReadonlyMap<string, ReadingPosition>>;
  load(path: string): Promise<ReadingPosition | undefined>;
  save(path: string, position: ReadingPosition): Promise<void>;
}

export interface ReaderSource {
  read(file: BookFile, signal: AbortSignal): Promise<ArrayBuffer>;
}

export interface Chapter {
  readonly index: number;
  readonly href: string;
  readonly label: string;
}

export interface TocEntry {
  readonly href: string;
  readonly label: string;
  readonly depth: number;
}

export interface ReaderTarget {
  readonly index: number;
  readonly fragment: string;
}

export interface LogicalChapter {
  readonly start: ReaderTarget;
  readonly last: number;
  readonly stop?: string;
  readonly tocIndex?: number;
  readonly label?: string;
}

export interface ReadingProgress {
  readonly percent: number;
  readonly page: number;
  readonly total: number;
}

export interface ReaderBook {
  readonly title: string;
  readonly chapters: readonly Chapter[];
  readonly toc: readonly TocEntry[];
  chapter(index: number): Promise<string>;
  logicalChapters(): Promise<readonly LogicalChapter[]>;
  indexProgress(): Promise<void>;
  progress(cfi: string, atEnd?: boolean): ReadingProgress | undefined;
  target(href: string, current?: number): ReaderTarget;
  indexFromCfi(cfi: string): number;
  cfi(range: Range, index: number): string;
  range(cfi: string, document: Document): Range;
  destroy(): void;
}

export type OpenReaderBook = (data: ArrayBuffer, signal: AbortSignal) => Promise<ReaderBook>;
