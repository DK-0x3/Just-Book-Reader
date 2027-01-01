import { describe, expect, it, vi, afterEach } from 'vitest';
import { PreferencesService } from '../src/app/preferences-service';
import { progressFor, readPosition, readPositions, withPosition } from '../src/app/reading-positions';
import { bookFingerprint, ReaderService, ReadingSession } from '../src/app/reader-service';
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
    logicalChapters: vi.fn(async () => []),
    indexProgress: vi.fn(async () => {}), progress: vi.fn(),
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

  it('lists only the active profile and clears known statistics when its fingerprint changes', () => {
    const saved = { ...position, progress: 0, fileSize: file.size, fileMtime: file.mtime };
    const original = {
      schemaVersion: 1,
      profiles: {
        desktop: { readingPositions: { [file.path]: { ...saved, extra: true }, 'old.epub': position } },
        mobile: { readingPositions: { [file.path]: { ...saved, progress: 100 } } },
      },
    };
    expect(readPositions(original, 'desktop')).toEqual(new Map([[file.path, saved], ['old.epub', position]]));
    expect(readPositions(original, 'mobile').get(file.path)?.progress).toBe(100);
    expect(readPositions(undefined, 'desktop').size).toBe(0);

    const earlier = withPosition(original, 'mobile', file.path, { ...position, progress: 27 });
    expect(readPosition(earlier, 'mobile', file.path)).toEqual({ ...saved, progress: 27 });
    const replacement = { ...position, fingerprint: 'sha256:' + 'b'.repeat(64) };
    const updated = withPosition(original, 'desktop', file.path, replacement);
    expect(readPosition(updated, 'desktop', file.path)).toEqual(replacement);
    expect(updated).toEqual({
      schemaVersion: 1,
      profiles: {
        desktop: { readingPositions: { [file.path]: { ...replacement, extra: true }, 'old.epub': position } },
        mobile: original.profiles.mobile,
      },
    });
  });

  it.each([{ progress: -1 }, { progress: 101 }, { progress: NaN }, { progress: '25' },
  { fileSize: -1 }, { fileSize: 1.5 }, { fileMtime: Infinity }])(
    'rejects invalid stored statistics and preserves the source document: %j', extras => {
      const invalid = { ...position, ...extras };
      const data = { schemaVersion: 1, profiles: { desktop: { readingPositions: { [file.path]: invalid } } } };
      expect(() => readPositions(data, 'desktop')).toThrow('invalid-reading-position');
      expect(() => readPosition(data, 'desktop', file.path)).toThrow('invalid-reading-position');
      expect(() => withPosition(data, 'desktop', file.path, position)).toThrow('invalid-reading-position');
      expect(data.profiles.desktop.readingPositions[file.path]).toBe(invalid);
    });

  it('notifies subscribers only after commit with the merged reading position', async () => {
    const memory = storage();
    const service = new PreferencesService(memory.adapter, 'desktop');
    const listener = vi.fn();
    const stop = service.subscribeReadingPositions(listener);
    const saved = { ...position, progress: 0, fileSize: file.size, fileMtime: file.mtime };
    vi.mocked(memory.adapter.update).mockImplementationOnce(async change => {
      change(undefined);
      throw new Error('incomplete-save');
    });
    await expect(service.readingStore.save(file.path, saved)).rejects.toThrow('incomplete-save');
    expect(listener).not.toHaveBeenCalled();

    const saving = service.readingStore.save(file.path, saved);
    expect(listener).not.toHaveBeenCalled();
    expect(await service.readingStore.loadAll()).toEqual(new Map([[file.path, saved]]));
    await saving;
    expect(listener).toHaveBeenLastCalledWith(file.path, saved);
    await service.readingStore.save(file.path, { ...position, progress: 42 });
    expect(listener).toHaveBeenLastCalledWith(file.path, { ...saved, progress: 42 });
    stop();
    await service.readingStore.save(file.path, { ...position, progress: 11 });
    expect(listener).toHaveBeenCalledTimes(2);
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

describe('reading snapshots', () => {
  it('shows card progress only for the matching file version, including zero and completion', () => {
    const saved = { ...position, progress: 60, fileSize: file.size, fileMtime: file.mtime };
    expect(progressFor(file, saved)).toBe(60);
    expect(progressFor(file, { ...saved, progress: 0 })).toBe(0);
    expect(progressFor(file, { ...saved, progress: 100 })).toBe(100);
    expect(progressFor({ ...file, size: file.size + 1 }, saved)).toBeUndefined();
    expect(progressFor({ ...file, mtime: file.mtime + 1 }, saved)).toBeUndefined();
    expect(progressFor(file, { ...position, progress: 60 })).toBeUndefined();
    expect(progressFor(file)).toBeUndefined();
  });

  it('keeps a known percentage only while the saved CFI still matches during indexing', () => {
    const saved = { ...position, progress: 35, fileSize: file.size, fileMtime: file.mtime };
    const original = withPosition(undefined, 'desktop', file.path, saved);
    const same = withPosition(original, 'desktop', file.path, position);
    expect(readPosition(same, 'desktop', file.path)).toEqual(saved);
    const moved = { ...position, cfi: 'epubcfi(/6/4!/4/2/1:10)' };
    const changed = withPosition(same, 'desktop', file.path, moved);
    expect(readPosition(changed, 'desktop', file.path)).toEqual({
      ...moved, fileSize: file.size, fileMtime: file.mtime,
    });
  });

  it('coalesces matching writes and commits changes to progress in order at the same CFI', async () => {
    const memory = storage();
    const preferences = new PreferencesService(memory.adapter, 'desktop');
    const session = new ReadingSession(book(), position.fingerprint, undefined, false, file, preferences.readingStore);
    const commits: (number | undefined)[] = [];
    preferences.subscribeReadingPositions((_, value) => commits.push(value.progress));
    const update = memory.adapter.update;
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    memory.adapter.update = vi.fn(async change => {
      await gate;
      await update(change);
    });
    const first = session.save(position.cfi);
    const indexed = session.save(position.cfi, 0);
    const duplicate = session.save(position.cfi, 0);
    const last = session.save(position.cfi, 100);
    session.destroy();
    await Promise.resolve();
    expect(memory.adapter.update).toHaveBeenCalledOnce();
    expect(commits).toEqual([]);
    release();
    await Promise.all([first, indexed, duplicate, last]);
    expect(commits).toEqual([undefined, 0, 100]);
    expect(await preferences.readingStore.load(file.path)).toEqual({
      ...position, progress: 100, fileSize: file.size, fileMtime: file.mtime,
    });
  });

  it('retries failed snapshots and saves an earlier percentage after moving back', async () => {
    const memory = storage();
    const preferences = new PreferencesService(memory.adapter, 'desktop');
    const session = new ReadingSession(book(), position.fingerprint, undefined, false, file, preferences.readingStore);
    await session.save(position.cfi, 42);
    await session.save(position.cfi, 42);
    expect(memory.adapter.update).toHaveBeenCalledOnce();
    vi.mocked(memory.adapter.update).mockRejectedValueOnce(new Error('disk-full'));
    await expect(session.save(position.cfi, 100)).rejects.toThrow('disk-full');
    expect(readPosition(memory.read(), 'desktop', file.path)?.progress).toBe(42);
    await session.save(position.cfi, 100);
    expect(readPosition(memory.read(), 'desktop', file.path)?.progress).toBe(100);
    await session.save(position.cfi, 42);
    expect(readPosition(memory.read(), 'desktop', file.path)?.progress).toBe(42);
    expect(memory.adapter.update).toHaveBeenCalledTimes(4);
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
    const store: ReadingStore = {
      load: vi.fn(async () => ({ ...position, fingerprint })), loadAll: vi.fn(), save: vi.fn(async () => {}),
    };
    const opened = book();
    const service = new ReaderService(source, store, async () => opened);
    const session = await service.open(file, new AbortController().signal);
    expect(session.position).toEqual({ ...position, fingerprint });
    await session.save(position.cfi, 19);
    expect(store.save).toHaveBeenCalledWith(file.path, {
      ...position, fingerprint, progress: 19, fileSize: file.size, fileMtime: file.mtime,
    });
    expect(store.loadAll).not.toHaveBeenCalled();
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
    const store: ReadingStore = { load: vi.fn(), loadAll: vi.fn(), save: vi.fn() };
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
    const service = new ReaderService(source, { load: vi.fn(), loadAll: vi.fn(), save: vi.fn() }, async () => book(), budget);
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
      { load: vi.fn(), loadAll: vi.fn(), save: vi.fn() }, async () => {
        controller.abort();
        return opened;
      });
    await expect(service.open(file, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(opened.destroy).toHaveBeenCalledOnce();
  });
});
