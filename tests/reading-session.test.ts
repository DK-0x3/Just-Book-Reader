import { describe, expect, it, vi, afterEach } from 'vitest';
import { PreferencesService } from '../src/app/preferences-service';
import { readPosition, withPosition } from '../src/app/reading-positions';
import { bookFingerprint, ReaderService } from '../src/app/reader-service';
import type { PreferencesStorage } from '../src/domain/preferences';
import type { ReaderBook, ReaderSource, ReadingStore } from '../src/domain/reader';
import { MAX_EPUB_BYTES } from '../src/domain/epub-limits';
import { LibraryWorkBudget } from '../src/app/library-work-budget';

const position = { fingerprint: 'sha256:' + 'a'.repeat(64), cfi: 'epubcfi(/6/2!/4/2/1:0)' };
const file = { path: 'books/test.epub', name: 'test', size: 3, mtime: 12 };

afterEach(() => vi.unstubAllGlobals());

function storage(initial?: unknown) {
  let data = initial;
  const adapter: PreferencesStorage = {
    read: vi.fn(async () => data),
    update: vi.fn(async change => {
      data = change(data);
    }),
  };
  return { adapter, read: () => data };
}

function book(): ReaderBook {
  return {
    title: 'Test', chapters: [{ index: 0, href: 'one', label: 'One' }], toc: [],
    chapter: vi.fn(async () => ''), target: vi.fn(() => ({ index: 0, fragment: '' })),
    indexFromCfi: vi.fn(() => 0), cfi: vi.fn(() => position.cfi),
    range: vi.fn(), destroy: vi.fn(),
  };
}

describe('reading positions in device profiles', () => {
  it('merges positions without changing appearance, other books, devices or unknown fields', () => {
    const original = {
      schemaVersion: 1, custom: 'keep', profiles: {
        mobile: { readingPositions: { other: position } },
        desktop: { galleryTheme: 'sepia', extra: true, readingPositions: { other: position, [file.path]: { ...position, future: 7 } } },
      },
    };
    const next = withPosition(original, 'desktop', file.path, { ...position, cfi: 'epubcfi(/6/4!/4/2/1:2)' });
    expect(next).toMatchObject({
      custom: 'keep', profiles: {
        mobile: original.profiles.mobile,
        desktop: { galleryTheme: 'sepia', extra: true, readingPositions: { other: position, [file.path]: { future: 7 } } },
      }
    });
    expect(readPosition(next, 'desktop', file.path)?.cfi).toBe('epubcfi(/6/4!/4/2/1:2)');
    expect(readPosition(original, 'desktop', file.path)).toEqual(position);
    expect(readPosition(undefined, 'desktop', file.path)).toBeUndefined();
  });

  it.each([null, { schemaVersion: 99 }, { schemaVersion: 1, profiles: { desktop: { readingPositions: [] } } },
    { schemaVersion: 1, profiles: { desktop: { readingPositions: { [file.path]: { ...position, cfi: 'bad' } } } } }])(
      'refuses corrupt/future data without replacing it: %j', data => {
        const before = JSON.stringify(data);
        expect(() => withPosition(data, 'desktop', file.path, position)).toThrow();
        expect(JSON.stringify(data)).toBe(before);
      });

  it('uses one queue for appearance and position writes and recovers after a failed save', async () => {
    const memory = storage();
    const service = new PreferencesService(memory.adapter, 'desktop');
    await Promise.all([service.setTheme('light'), service.readingStore.save(file.path, position), service.setCardSize('large')]);
    expect(memory.read()).toMatchObject({
      profiles: {
        desktop: {
          galleryTheme: 'light', galleryCardSize: 'large', readingPositions: { [file.path]: position },
        }
      }
    });
    vi.mocked(memory.adapter.update).mockRejectedValueOnce(new Error('disk-full'));
    await expect(service.readingStore.save('second', position)).rejects.toThrow('disk-full');
    await service.readingStore.save('second', position);
    await service.flush();
    expect(await service.readingStore.load('second')).toEqual(position);
    service.dispose();
    await expect(service.readingStore.save('third', position)).rejects.toThrow('preferences-closed');
  });
});

describe('reader opening and fingerprint', () => {
  it('hashes contents independently of file timestamps and falls back if Web Crypto is unavailable', async () => {
    const bytes = new Uint8Array([1, 2, 3]).buffer;
    const hash = await bookFingerprint(bytes, file);
    expect(hash).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(await bookFingerprint(bytes, { ...file, mtime: 99 })).toBe(hash);
    expect(await bookFingerprint(new Uint8Array([3, 2, 1]).buffer, file)).not.toBe(hash);
    vi.stubGlobal('crypto', undefined);
    expect(await bookFingerprint(bytes, file)).toBe('stat:3:12');
    const fingerprint = await bookFingerprint(bytes, { ...file, mtime: 12.5 });
    const saved = withPosition(undefined, 'desktop', file.path, { ...position, fingerprint });
    expect(readPosition(saved, 'desktop', file.path)?.fingerprint).toBe('stat:3:12.5');
  });

  it('restores matching content, discards a replaced book position and permits reading after a storage error', async () => {
    const data = new Uint8Array([1, 2, 3]).buffer;
    const fingerprint = await bookFingerprint(data, file);
    const source: ReaderSource = { read: vi.fn(async () => data) };
    const store: ReadingStore = { load: vi.fn(async () => ({ ...position, fingerprint })), save: vi.fn(async () => {}) };
    const opened = book();
    const service = new ReaderService(source, store, async () => opened);
    const session = await service.open(file, new AbortController().signal);
    expect(session.position).toEqual({ ...position, fingerprint });
    await session.save(position.cfi);
    expect(store.save).toHaveBeenCalledWith(file.path, { ...position, fingerprint });
    session.destroy();
    expect(opened.destroy).toHaveBeenCalledOnce();
    vi.mocked(store.load).mockResolvedValueOnce(position);
    expect((await service.open(file, new AbortController().signal)).position).toBeUndefined();
    vi.mocked(store.load).mockRejectedValueOnce(new Error('corrupt'));
    expect((await service.open(file, new AbortController().signal)).positionError).toBe(true);
  });

  it('rejects oversized input before IO and ignores a native read completed after cancellation', async () => {
    let finish: (data: ArrayBuffer) => void = () => {};
    const source: ReaderSource = {
      read: vi.fn(() => new Promise<ArrayBuffer>(resolve => {
        finish = resolve;
      }))
    };
    const store: ReadingStore = { load: vi.fn(), save: vi.fn() };
    const open = vi.fn(async () => book());
    const service = new ReaderService(source, store, open);
    await expect(service.open({ ...file, size: MAX_EPUB_BYTES + 1 }, new AbortController().signal)).rejects.toThrow('too-large');
    expect(source.read).not.toHaveBeenCalled();
    const controller = new AbortController();
    const pending = service.open(file, controller.signal);
    await vi.waitFor(() => expect(source.read).toHaveBeenCalledOnce());
    controller.abort();
    finish(new ArrayBuffer(3));
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(store.load).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it('shares IO capacity with indexing, releases a cancelled queued request and retains a pending native read lease', async () => {
    const budget = new LibraryWorkBudget();
    const first = budget.acquire(3, false);
    const second = budget.acquire(3, false);
    if (!first || !second) throw new Error('Missing initial leases');
    let finish: (data: ArrayBuffer) => void = () => {};
    const source: ReaderSource = {
      read: vi.fn(() => new Promise<ArrayBuffer>(resolve => {
        finish = resolve;
      }))
    };
    const service = new ReaderService(source, { load: async () => undefined, save: async () => {} }, async () => book(), budget);
    const queued = new AbortController();
    const waiting = service.open(file, queued.signal);
    queued.abort();
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
    expect(source.read).not.toHaveBeenCalled();
    const resumeIndexing = vi.fn(() => budget.acquire(3, true));
    const stopIndexing = budget.subscribe(resumeIndexing);
    const active = new AbortController();
    const reading = service.open(file, active.signal);
    first.release();
    await vi.waitFor(() => expect(source.read).toHaveBeenCalledOnce());
    expect(resumeIndexing).toHaveBeenCalled();
    expect(resumeIndexing).toHaveReturnedWith(undefined);
    stopIndexing();
    active.abort();
    expect(budget.acquire(3, false)).toBeUndefined();
    finish(new ArrayBuffer(3));
    await expect(reading).rejects.toMatchObject({ name: 'AbortError' });
    const freed = budget.acquire(3, false);
    expect(freed).toBeDefined();
    freed?.release();
    second.release();
  });

  it('destroys a book returned after cancellation during engine startup', async () => {
    const controller = new AbortController();
    const opened = book();
    const service = new ReaderService({ read: async () => new ArrayBuffer(3) },
      { load: async () => undefined, save: async () => {} }, async () => {
        controller.abort();
        return opened;
      });
    await expect(service.open(file, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(opened.destroy).toHaveBeenCalledOnce();
  });
});
