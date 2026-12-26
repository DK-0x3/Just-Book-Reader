import type { BookFile } from '../domain/library';
import { MAX_EPUB_BYTES } from '../domain/epub-limits';
import type {
  OpenReaderBook,
  ReaderBook,
  ReaderSource,
  ReadingPosition,
  ReadingStore,
} from '../domain/reader';
import { LibraryWorkBudget } from './library-work-budget';

export async function bookFingerprint(data: ArrayBuffer, file: BookFile): Promise<string> {
  try {
    const hash = await globalThis.crypto.subtle.digest('SHA-256', data);
    return `sha256:${Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')}`;
  } catch {
    return `stat:${file.size}:${file.mtime}`;
  }
}

function samePosition(a: ReadingPosition, b: ReadingPosition): boolean {
  return a.fingerprint === b.fingerprint
    && a.cfi === b.cfi
    && a.progress === b.progress
    && a.fileSize === b.fileSize
    && a.fileMtime === b.fileMtime;
}

export class ReadingSession {
  private lastWrite?: {
    position: ReadingPosition;
    promise: Promise<void>;
  };

  constructor(
    readonly book: ReaderBook,
    readonly fingerprint: string,
    readonly position: ReadingPosition | undefined,
    readonly positionError: boolean,
    private readonly file: BookFile,
    private readonly store: ReadingStore,
  ) {}

  save(cfi: string, progress?: number): Promise<void> {
    const position: ReadingPosition = {
      fingerprint: this.fingerprint,
      cfi,
      fileSize: this.file.size,
      fileMtime: this.file.mtime,
      ...(progress === undefined ? {} : { progress }),
    };
    if (this.lastWrite && samePosition(this.lastWrite.position, position)) return this.lastWrite.promise;

    // Validate before teardown, then let the shared preferences queue finish the write.
    this.book.indexFromCfi(cfi);
    const promise = this.store.save(this.file.path, position).catch(error => {
      if (this.lastWrite?.promise === promise) this.lastWrite = undefined;
      throw error;
    });
    this.lastWrite = { position, promise };
    return promise;
  }

  destroy(): void {
    this.book.destroy();
  }
}

export class ReaderService {
  constructor(
    private readonly source: ReaderSource,
    private readonly store: ReadingStore,
    private readonly openBook: OpenReaderBook,
    private readonly budget = new LibraryWorkBudget(),
  ) {}

  async open(file: BookFile, signal: AbortSignal): Promise<ReadingSession> {
    signal.throwIfAborted();
    if (file.size > MAX_EPUB_BYTES) throw new Error('too-large');
    const lease = await this.budget.waitForReader(file.size, signal);
    try {
      signal.throwIfAborted();
      const data = await this.source.read(file, signal);
      signal.throwIfAborted();
      if (data.byteLength > MAX_EPUB_BYTES) throw new Error('too-large');
      const fingerprint = await bookFingerprint(data, file);
      signal.throwIfAborted();
      let position: ReadingPosition | undefined;
      let positionError = false;
      try {
        position = await this.store.load(file.path);
      } catch {
        positionError = true;
      }
      signal.throwIfAborted();
      const book = await this.openBook(data, signal);
      try {
        signal.throwIfAborted();
        return new ReadingSession(
          book,
          fingerprint,
          position?.fingerprint === fingerprint ? position : undefined,
          positionError,
          file,
          this.store,
        );
      } catch (error) {
        book.destroy();
        throw error;
      }
    } finally {
      lease.release();
    }
  }
}
