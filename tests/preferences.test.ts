import { describe, expect, it, vi } from 'vitest';
import type { DataAdapter } from 'obsidian';
import {
  readCardSize,
  readReaderSettings,
  readSort,
  readTheme,
  withCardSize,
  withReaderSettings,
  withSort,
  withTheme,
} from '../src/app/preferences';
import { PreferencesService } from '../src/app/preferences-service';
import { createObsidianPreferencesStorage } from '../src/obsidian/preferences';
import {
  galleryCardSizes,
  type GalleryCardSize,
  type GalleryTheme,
  type PreferencesStorage,
} from '../src/domain/preferences';
import { defaultReaderSettings, type ReaderSettings } from '../src/domain/reader-settings';

function memoryStorage(initial?: unknown) {
  let data = initial;
  const storage: PreferencesStorage = {
    read: vi.fn(async () => data),
    update: vi.fn(async change => {
      data = change(data);
    }),
  };
  return {
    storage, data: () => data, replace: (value: unknown) => {
      data = value;
    }
  };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('interface language', () => {
  it('defaults to the host language and persists overrides per profile', async () => {
    const { storage } = memoryStorage(withTheme(undefined, 'desktop', 'dark'));
    const desktop = new PreferencesService(storage, 'desktop');
    await desktop.load();
    expect(desktop.snapshot().language).toBe('auto');
    await desktop.setLanguage('ru');

    const reopened = new PreferencesService(storage, 'desktop');
    const mobile = new PreferencesService(storage, 'mobile');
    await Promise.all([reopened.load(), mobile.load()]);
    expect(reopened.snapshot()).toMatchObject({ language: 'ru', theme: 'dark' });
    expect(mobile.snapshot().language).toBe('auto');

    await reopened.setLanguage('en');
    await desktop.refresh();
    expect(desktop.snapshot().language).toBe('en');
    await desktop.setLanguage('auto');
    await reopened.refresh();
    expect(reopened.snapshot().language).toBe('auto');
  });

  it('rolls back a failed language change and preserves the stored document', async () => {
    const s = memoryStorage();
    const service = new PreferencesService(s.storage, 'desktop');
    await service.load();
    await service.setLanguage('ru');
    s.replace({ schemaVersion: 2 });
    const saving = service.setLanguage('en');
    expect(service.snapshot().language).toBe('en');
    expect(await saving).toBe(false);
    expect(service.snapshot()).toMatchObject({ language: 'ru', error: 'save' });
    expect(s.data()).toEqual({ schemaVersion: 2 });
  });
});

describe('theme preference format', () => {
  it('defaults missing data and missing profiles to Obsidian without adding future settings', () => {
    expect(readTheme(undefined, 'desktop')).toBe('obsidian');
    expect(readTheme({ schemaVersion: 1 }, 'mobile')).toBe('obsidian');
    expect(withTheme(undefined, 'desktop', 'sepia')).toEqual({ schemaVersion: 1, profiles: { desktop: { galleryTheme: 'sepia' } } });
  });

  it('merges immutably and preserves unknown root fields, profile fields and other profiles', () => {
    const mobile = Object.freeze({ galleryTheme: 'eink', extra: { keep: true } });
    const desktop = Object.freeze({ galleryTheme: 'dark', custom: 'keep' });
    const source = Object.freeze({ schemaVersion: 1, unknown: ['keep'], profiles: Object.freeze({ desktop, mobile, tablet: { custom: 7 } }) });
    const changed = withTheme(source, 'desktop', 'light');
    expect(changed).toEqual({
      schemaVersion: 1, unknown: ['keep'], profiles: {
        desktop: { galleryTheme: 'light', custom: 'keep' }, mobile, tablet: { custom: 7 },
      }
    });
    expect(readTheme(source, 'desktop')).toBe('dark');
    expect(readTheme(changed, 'mobile')).toBe('eink');
    expect(changed).not.toBe(source);
  });

  it.each([null, [], false, 'invalid', {}, { schemaVersion: 2 }, { schemaVersion: 1, profiles: [] },
    { schemaVersion: 1, profiles: { desktop: null } }, { schemaVersion: 1, profiles: { desktop: { galleryTheme: 'future' } } }])(
      'refuses malformed/future data without replacing it: %j', data => {
        expect(() => readTheme(data, 'desktop')).toThrow();
        expect(() => withTheme(data, 'desktop', 'dark')).toThrow();
      });

  it('validates a runtime theme value and leaves unknown profiles untouched', () => {
    expect(() => withTheme(undefined, 'desktop', 'invalid' as GalleryTheme)).toThrow('invalid-theme');
    const source = { schemaVersion: 1, profiles: { other: 'opaque future data' } };
    expect(withTheme(source, 'desktop', 'dark')).toMatchObject({ profiles: { other: 'opaque future data', desktop: { galleryTheme: 'dark' } } });
  });
});

describe('host preference service', () => {
  it('refreshes gallery preferences and progress together without reloading unchanged reader settings', async () => {
    const s = memoryStorage();
    const service = new PreferencesService(s.storage, 'desktop');
    await service.load();
    await service.setTheme('dark');
    const reader = service.snapshot().reader;
    const saved = { fingerprint: 'stat:12:34', cfi: 'epubcfi(/6/2!/4/2/1:10)', progress: 64 };
    s.replace({
      schemaVersion: 1,
      profiles: {
        desktop: { galleryTheme: 'sepia', readerSettings: { ...reader }, readingPositions: { 'Test.epub': saved } },
        mobile: { galleryTheme: 'light' },
      },
    });
    expect((await service.refresh()).get('Test.epub')).toEqual(saved);
    expect(service.snapshot().theme).toBe('sepia');
    expect(service.snapshot().reader).toBe(reader);
    s.replace({ schemaVersion: 2 });
    await expect(service.refresh()).rejects.toThrow();
    expect(service.snapshot()).toMatchObject({ theme: 'sepia', error: 'load' });
    expect(s.data()).toEqual({ schemaVersion: 2 });
    s.replace(undefined);
    expect((await service.refresh()).size).toBe(0);
    expect(service.snapshot()).toMatchObject({ theme: 'obsidian', error: undefined });
    expect(s.storage.update).toHaveBeenCalledOnce();
  });

  it('preserves a choice made during refresh and observes previously queued writes', async () => {
    const s = memoryStorage();
    const service = new PreferencesService(s.storage, 'desktop');
    await service.load();
    const gate = deferred();
    const read = s.storage.read;
    s.storage.read = vi.fn(async () => {
      await gate.promise;
      return read();
    });
    const saved = { fingerprint: 'stat:12:34', cfi: 'epubcfi(/6/2!/4/2/1:10)', progress: 25 };
    const write = service.readingStore.save('Test.epub', saved);
    const refreshing = service.refresh();
    await vi.waitFor(() => expect(s.storage.read).toHaveBeenCalledOnce(), { interval: 1 });
    const changing = service.setTheme('light');
    gate.resolve();
    expect((await refreshing).get('Test.epub')).toEqual(saved);
    expect(service.snapshot().theme).toBe('light');
    await Promise.all([write, changing]);
    expect(readTheme(s.data(), 'desktop')).toBe('light');
  });

  it('loads once, notifies subscribers and keeps the selected device profile', async () => {
    const s = memoryStorage({ schemaVersion: 1, profiles: { desktop: { galleryTheme: 'light' }, mobile: { galleryTheme: 'eink' } } });
    const service = new PreferencesService(s.storage, 'mobile');
    const listener = vi.fn();
    const stop = service.subscribe(listener);
    await Promise.all([service.load(), service.load()]);
    expect(s.storage.read).toHaveBeenCalledOnce();
    expect(service.snapshot()).toEqual({
      language: 'auto', theme: 'eink', cardSize: 'medium', sort: 'title', reader: defaultReaderSettings,
      loading: false, saving: false, error: undefined,
    });
    stop();
    const calls = listener.mock.calls.length;
    await service.setTheme('sepia');
    expect(listener).toHaveBeenCalledTimes(calls);
    expect(readTheme(s.data(), 'desktop')).toBe('light');
    expect(readTheme(s.data(), 'mobile')).toBe('sepia');
    service.dispose();
  });

  it('serializes rapid changes and merges each against the latest document', async () => {
    const s = memoryStorage({ schemaVersion: 1 });
    const gate = deferred();
    let active = 0;
    let peak = 0;
    let updates = 0;
    s.storage.update = vi.fn(async change => {
      active++; peak = Math.max(peak, active);
      if (++updates === 1) await gate.promise;
      s.replace(change(s.data()));
      active--;
    });
    const service = new PreferencesService(s.storage, 'desktop');
    await service.load();
    const first = service.setTheme('dark');
    const second = service.setTheme('sepia');
    await vi.waitFor(() => expect(s.storage.update).toHaveBeenCalledOnce(), { interval: 1 });
    expect(service.snapshot()).toMatchObject({ theme: 'sepia', saving: true });
    s.replace({ schemaVersion: 1, keep: 42, profiles: { mobile: { galleryTheme: 'eink' } } });
    gate.resolve();
    expect(await Promise.all([first, second])).toEqual([true, true]);
    await service.flush();
    expect(peak).toBe(1);
    expect(service.snapshot()).toMatchObject({ theme: 'sepia', saving: false, error: undefined });
    expect(s.data()).toEqual({ schemaVersion: 1, keep: 42, profiles: { mobile: { galleryTheme: 'eink' }, desktop: { galleryTheme: 'sepia' } } });
    service.dispose();
  });

  it('rolls back a failed write, hides raw errors and allows the next queued change', async () => {
    const s = memoryStorage(withTheme(undefined, 'desktop', 'light'));
    const original = s.storage.update;
    s.storage.update = vi.fn().mockRejectedValueOnce(new Error('private filesystem detail')).mockImplementation(original);
    const service = new PreferencesService(s.storage, 'desktop');
    await service.load();
    expect(await service.setTheme('dark')).toBe(false);
    expect(service.snapshot()).toMatchObject({ theme: 'light', saving: false, error: 'save' });
    expect(JSON.stringify(service.snapshot())).not.toContain('filesystem');
    expect(await service.setTheme('sepia')).toBe(true);
    expect(service.snapshot()).toMatchObject({ theme: 'sepia', error: undefined });
    service.dispose();
  });

  it('keeps the latest requested theme visible and rolls back its failure to the last successful write', async () => {
    const s = memoryStorage();
    const gate = deferred();
    const original = s.storage.update;
    let count = 0;
    s.storage.update = vi.fn(async change => {
      if (++count === 1) {
        await gate.promise;
        await original(change);
      }
      else throw new Error('failed later write');
    });
    const service = new PreferencesService(s.storage, 'desktop');
    await service.load();
    const first = service.setTheme('dark');
    const latest = service.setTheme('light');
    await vi.waitFor(() => expect(s.storage.update).toHaveBeenCalledOnce(), { interval: 1 });
    expect(service.snapshot()).toMatchObject({ theme: 'light', saving: true });
    gate.resolve();
    expect(await Promise.all([first, latest])).toEqual([true, false]);
    expect(service.snapshot()).toMatchObject({ theme: 'dark', saving: false, error: 'save' });
    expect(readTheme(s.data(), 'desktop')).toBe('dark');
    service.dispose();
  });

  it('does not replace a pending choice when the initial read completes', async () => {
    const s = memoryStorage(withTheme(undefined, 'desktop', 'dark'));
    const gate = deferred();
    const read = s.storage.read;
    s.storage.read = vi.fn(async () => {
      await gate.promise;
      return read();
    });
    const service = new PreferencesService(s.storage, 'desktop');
    const writing = service.setTheme('light');
    expect(service.snapshot()).toMatchObject({ theme: 'light', loading: true, saving: true });
    gate.resolve();
    expect(await writing).toBe(true);
    expect(service.snapshot()).toMatchObject({ theme: 'light', loading: false, saving: false });
    service.dispose();
  });

  it('does not expose an older failed write as the error of a newer pending choice', async () => {
    const s = memoryStorage();
    const firstGate = deferred();
    const lastGate = deferred();
    const update = s.storage.update;
    let count = 0;
    s.storage.update = vi.fn(async change => {
      if (++count === 1) {
        await firstGate.promise;
        throw new Error('older request failed');
      }
      await lastGate.promise;
      await update(change);
    });
    const service = new PreferencesService(s.storage, 'desktop');
    await service.load();
    const first = service.setTheme('dark');
    const latest = service.setTheme('sepia');
    firstGate.resolve();
    await vi.waitFor(() => expect(s.storage.update).toHaveBeenCalledTimes(2), { interval: 1 });
    expect(service.snapshot()).toMatchObject({ theme: 'sepia', saving: true, error: undefined });
    lastGate.resolve();
    expect(await Promise.all([first, latest])).toEqual([false, true]);
    service.dispose();
  });

  it('rejects writes against a corrupt/future document, including a document changed since loading', async () => {
    const s = memoryStorage({ schemaVersion: 2, data: 'keep' });
    const service = new PreferencesService(s.storage, 'desktop');
    await service.load();
    expect(service.snapshot()).toMatchObject({ theme: 'obsidian', error: 'load' });
    expect(await service.setTheme('light')).toBe(false);
    expect(s.data()).toEqual({ schemaVersion: 2, data: 'keep' });
    s.replace(withTheme(undefined, 'desktop', 'light'));
    expect(await service.setTheme('dark')).toBe(true);
    s.replace({ schemaVersion: 99, data: 'newer' });
    expect(await service.setTheme('sepia')).toBe(false);
    expect(service.snapshot().theme).toBe('dark');
    expect(s.data()).toEqual({ schemaVersion: 99, data: 'newer' });
    service.dispose();
  });

  it('finishes authorized writes after disposal, stops notifications and refuses new requests', async () => {
    const s = memoryStorage();
    const gate = deferred();
    const original = s.storage.update;
    s.storage.update = vi.fn(async change => {
      await gate.promise;
      await original(change);
    });
    const service = new PreferencesService(s.storage, 'desktop');
    await service.load();
    const listener = vi.fn();
    service.subscribe(listener);
    const writing = service.setTheme('dark');
    await vi.waitFor(() => expect(s.storage.update).toHaveBeenCalledOnce(), { interval: 1 });
    service.dispose();
    const calls = listener.mock.calls.length;
    gate.resolve();
    expect(await writing).toBe(true);
    expect(await service.setTheme('light')).toBe(false);
    expect(listener).toHaveBeenCalledTimes(calls);
    expect(readTheme(s.data(), 'desktop')).toBe('dark');
  });
});

describe('reader preferences', () => {
  it.each([
    ['chapters', 'chapters', 'scroll'],
    ['pages', 'book', 'pages'],
    ['scroll', 'book', 'scroll'],
  ] as const)('maps legacy %s to %s / %s and replaces it on the next reader settings write', (mode, scope, navigation) => {
    const stored = { mode, fontSize: 20, custom: true };
    const mobile = { readerSettings: { mode: 'pages' }, gallerySort: 'author' };
    const source = { schemaVersion: 1, keep: 42, profiles: { desktop: { readerSettings: stored }, mobile } };
    const settings = { ...defaultReaderSettings, scope, navigation, fontSize: 20 };

    expect(readReaderSettings(source, 'desktop')).toEqual(settings);
    expect(withSort(source, 'desktop', 'author').profiles).toEqual({
      desktop: { readerSettings: stored, gallerySort: 'author' }, mobile,
    });
    expect(withReaderSettings(source, 'desktop', { ...settings, alignment: 'center' })).toEqual({
      ...source,
      profiles: { desktop: { readerSettings: { ...settings, alignment: 'center', custom: true } }, mobile },
    });
    expect(source.profiles.desktop.readerSettings).toBe(stored);
  });

  it('loads older profiles and preserves unknown fields and the other device on save', () => {
    const mobile = { readerSettings: { mode: 'scroll', fontSize: 20 } };
    const old = { schemaVersion: 1, profiles: {
      desktop: { galleryTheme: 'sepia', readerSettings: { future: true } }, mobile,
    } };
    expect(readReaderSettings(old, 'desktop')).toEqual(defaultReaderSettings);
    const next = withReaderSettings(old, 'desktop', { ...defaultReaderSettings, navigation: 'pages', margin: 16 });
    expect(readReaderSettings(next, 'desktop')).toMatchObject({ scope: 'chapters', navigation: 'pages', margin: 16 });
    expect(next).toMatchObject({ profiles: {
      desktop: { galleryTheme: 'sepia', readerSettings: { future: true } }, mobile,
    } });
  });

  it('rejects invalid values and keeps unreadable stored settings intact', async () => {
    const bad = { schemaVersion: 1, profiles: { desktop: { readerSettings: { fontSize: -2, mode: 'future' } } } };
    const s = memoryStorage(bad);
    const service = new PreferencesService(s.storage, 'desktop');
    await service.load();
    expect(service.snapshot()).toMatchObject({ reader: defaultReaderSettings, error: 'load' });
    expect(await service.setReaderSettings({ ...defaultReaderSettings, margin: Infinity })).toBe(false);
    expect(await service.setReaderSettings({ navigation: 'pages' } as ReaderSettings)).toBe(false);
    expect(s.storage.update).not.toHaveBeenCalled();
    expect(await service.setReaderSettings({ ...defaultReaderSettings, navigation: 'pages' })).toBe(false);
    expect(s.data()).toEqual(bad);
    expect(await service.setTheme('sepia')).toBe(true);
    expect(service.snapshot()).toMatchObject({ theme: 'sepia', error: 'save' });
  });

  it.each([
    { scope: 'future' },
    { navigation: 'future' },
    { alignment: 'future' },
  ])('refuses invalid reader settings: %j', async patch => {
    const s = memoryStorage();
    const service = new PreferencesService(s.storage, 'desktop');
    expect(await service.setReaderSettings({ ...defaultReaderSettings, ...patch } as ReaderSettings)).toBe(false);
    expect(s.storage.update).not.toHaveBeenCalled();
    const data = { schemaVersion: 1, profiles: { desktop: { readerSettings: patch } } };
    expect(() => withReaderSettings(data, 'desktop', defaultReaderSettings)).toThrow('invalid-reader-settings');
  });

  it('keeps the loading warning for corrupt reading settings after updating the theme', async () => {
    const badReaderSettings = { fontSize: -2 };
    const s = memoryStorage({ schemaVersion: 1, profiles: { desktop: { readerSettings: badReaderSettings } } });
    const service = new PreferencesService(s.storage, 'desktop');
    await service.load();
    expect(await service.setTheme('eink')).toBe(true);
    expect(service.snapshot()).toMatchObject({ theme: 'eink', error: 'load' });
    expect(s.data()).toMatchObject({ profiles: { desktop: { readerSettings: badReaderSettings } } });
  });

  it('rolls back to the last saved typography if a later choice fails', async () => {
    const s = memoryStorage();
    vi.mocked(s.storage.update).mockRejectedValueOnce(new Error('write failed'));
    const service = new PreferencesService(s.storage, 'desktop');
    expect(await service.setReaderSettings({ ...defaultReaderSettings, font: 'mono' })).toBe(false);
    expect(service.snapshot().reader).toEqual(defaultReaderSettings);
    expect(await service.setReaderSettings({ ...defaultReaderSettings, font: 'sans' })).toBe(true);
    expect(readReaderSettings(s.data(), 'desktop').font).toBe('sans');
  });
});

describe('desktop text width', () => {
  it('defaults older profiles to 80 ch and restores custom widths without changing the mobile profile', async () => {
    const mobile = { readerSettings: { fontSize: 22, textWidth: 100 } };
    const storage = memoryStorage({
      schemaVersion: 1,
      profiles: { desktop: { readerSettings: { fontSize: 17 } }, mobile },
    });
    const service = new PreferencesService(storage.storage, 'desktop');
    await service.load();
    expect(service.snapshot().reader.textWidth).toBe(80);
    expect(await service.setReaderSettings({ ...service.snapshot().reader, textWidth: 87 })).toBe(true);
    const reopened = new PreferencesService(storage.storage, 'desktop');
    await reopened.load();
    expect(reopened.snapshot().reader).toMatchObject({ fontSize: 17, textWidth: 87 });
    expect(storage.data()).toMatchObject({ profiles: { mobile } });
  });

  it.each([20, 60, 70, 80, 90, 100, 240])('accepts a width of %i ch', textWidth => {
    const data = withReaderSettings(undefined, 'desktop', { ...defaultReaderSettings, textWidth });
    expect(readReaderSettings(data, 'desktop').textWidth).toBe(textWidth);
  });

  it.each([19, 241, 87.5, Infinity, NaN, '80', null])('rejects invalid widths (%s)', textWidth => {
    const data = { schemaVersion: 1, profiles: { desktop: { readerSettings: { textWidth } } } };
    expect(() => readReaderSettings(data, 'desktop')).toThrow('invalid-reader-settings');
    expect(() => withReaderSettings(data, 'desktop', defaultReaderSettings)).toThrow('invalid-reader-settings');
  });
});

describe('gallery sort preferences', () => {
  it('defaults to title and reloads sort independently for the two device profiles', async () => {
    const source = {
      schemaVersion: 1,
      custom: true,
      profiles: { desktop: { galleryTheme: 'sepia' }, mobile: { galleryTheme: 'eink', keep: 42 } },
    };
    const s = memoryStorage(source);
    const desktop = new PreferencesService(s.storage, 'desktop');
    const mobile = new PreferencesService(s.storage, 'mobile');
    await desktop.load();
    expect(desktop.snapshot().sort).toBe('title');
    expect(await desktop.setSort('author')).toBe(true);
    await mobile.load();
    expect(mobile.snapshot().sort).toBe('title');
    expect(readSort(s.data(), 'desktop')).toBe('author');
    expect(s.data()).toEqual({
      ...source, profiles: {
        ...source.profiles, desktop: { ...source.profiles.desktop, gallerySort: 'author' },
      },
    });
    const reopenedDesktop = new PreferencesService(s.storage, 'desktop');
    await reopenedDesktop.load();
    expect(reopenedDesktop.snapshot().sort).toBe('author');
  });

  it('preserves invalid stored sort while still loading and updating appearance', async () => {
    const invalid = { schemaVersion: 1, profiles: { desktop: { galleryTheme: 'sepia', gallerySort: 'future' } } };
    const s = memoryStorage(invalid);
    const service = new PreferencesService(s.storage, 'desktop');
    await service.load();

    expect(service.snapshot()).toMatchObject({ sort: 'title', theme: 'sepia', error: 'load' });
    expect(await service.setTheme('eink')).toBe(true);
    expect(service.snapshot()).toMatchObject({ sort: 'title', theme: 'eink', error: 'load' });
    expect(await service.setSort('author')).toBe(false);
    expect(service.snapshot()).toMatchObject({ sort: 'title', theme: 'eink', error: 'save' });
    expect(s.data()).toMatchObject({ profiles: { desktop: { gallerySort: 'future', galleryTheme: 'eink' } } });
  });
});

describe('native preference storage', () => {
  function storage(json?: string) {
    let contents = json;
    const adapter = {
      exists: vi.fn(async () => contents !== undefined), read: vi.fn(async () => contents),
      write: vi.fn(async (_path: string, next: string) => {
        contents = next;
      }),
      process: vi.fn(async (_path: string, change: (value: string) => string) => {
        contents = change(contents ?? '');
        return contents;
      }),
    };
    return { adapter, port: createObsidianPreferencesStorage(adapter as unknown as DataAdapter, '.obsidian/plugins/just-book-reader'), contents: () => contents };
  }

  it('creates missing data and updates existing data through the adapter process API', async () => {
    const s = storage();
    const service = new PreferencesService(s.port, 'desktop');
    await service.load();
    expect(await service.setTheme('dark')).toBe(true);
    expect(s.adapter.write).toHaveBeenCalledOnce();
    expect(s.adapter.write.mock.calls[0]?.[0]).toBe('.obsidian/plugins/just-book-reader/data.json');
    expect(await service.setTheme('sepia')).toBe(true);
    expect(s.adapter.process).toHaveBeenCalledOnce();
    expect(readTheme(JSON.parse(s.contents() ?? ''), 'desktop')).toBe('sepia');
    service.dispose();
  });

  it.each(['{broken', 'null', '{"schemaVersion":9,"keep":true}'])(
    'preserves raw malformed/future JSON %s when loading and saving fail', async json => {
      const s = storage(json);
      const service = new PreferencesService(s.port, 'desktop');
      await service.load();
      expect(service.snapshot().error).toBe('load');
      expect(await service.setTheme('dark')).toBe(false);
      expect(s.contents()).toBe(json);
      expect(s.adapter.write).not.toHaveBeenCalled();
      service.dispose();
    });
});

describe('card size preference format', () => {
  it('defaults old theme-only data to medium without writing new fields', () => {
    expect(readCardSize(undefined, 'desktop')).toBe('medium');
    const data = withTheme(undefined, 'mobile', 'eink');
    expect(readCardSize(data, 'mobile')).toBe('medium');
    expect(data).toEqual({ schemaVersion: 1, profiles: { mobile: { galleryTheme: 'eink' } } });
  });

  it.each(galleryCardSizes)('persists %s while preserving theme, unknown fields and the other profile', size => {
    const source = Object.freeze({
      schemaVersion: 1,
      keep: 7,
      profiles: Object.freeze({
        desktop: Object.freeze({ galleryTheme: 'sepia', extra: true }),
        mobile: Object.freeze({ galleryCardSize: 'small', galleryTheme: 'eink' }),
      }),
    });
    const next = withCardSize(source, 'desktop', size);
    expect(readCardSize(next, 'desktop')).toBe(size);
    expect(readTheme(next, 'desktop')).toBe('sepia');
    expect(next).toEqual({
      ...source,
      profiles: { ...source.profiles, desktop: { ...source.profiles.desktop, galleryCardSize: size } },
    });
    expect(readCardSize(source, 'desktop')).toBe('medium');
    expect(readCardSize(withTheme(next, 'desktop', 'dark'), 'desktop')).toBe(size);
  });

  it.each([null, [], false, {}, { schemaVersion: 2 }, { schemaVersion: 1, profiles: [] },
    { schemaVersion: 1, profiles: { desktop: null } },
    { schemaVersion: 1, profiles: { desktop: { galleryCardSize: 'future' } } },
    { schemaVersion: 1, profiles: { desktop: { galleryCardSize: null } } },
  ])('refuses invalid data instead of replacing it: %j', data => {
    expect(() => readCardSize(data, 'desktop')).toThrow();
    expect(() => withCardSize(data, 'desktop', 'large')).toThrow();
    expect(() => withTheme(data, 'desktop', 'light')).toThrow();
  });

  it('refuses invalid runtime sizes and invalid known fields', () => {
    expect(() => withCardSize(undefined, 'desktop', 'invalid' as GalleryCardSize)).toThrow('invalid-card-size');
    expect(() => withCardSize(withTheme(undefined, 'desktop', 'light'), 'desktop', null as unknown as GalleryCardSize)).toThrow();
    expect(() => withCardSize({ schemaVersion: 1, profiles: { desktop: { galleryTheme: 'future' } } }, 'desktop', 'small')).toThrow();
  });
});

describe('shared appearance queue', () => {
  it('merges rapid size, sort and theme requests without losing any latest choice', async () => {
    const s = memoryStorage();
    const gate = deferred();
    const update = s.storage.update;
    let count = 0;
    s.storage.update = vi.fn(async change => {
      if (++count === 1) await gate.promise;
      await update(change);
    });
    const service = new PreferencesService(s.storage, 'desktop');
    await service.load();
    const requests = [
      service.setCardSize('large'),
      service.setSort('author'),
      service.setTheme('sepia'),
      service.setCardSize('huge'),
    ];
    expect(service.snapshot()).toMatchObject({ theme: 'sepia', cardSize: 'huge', sort: 'author', saving: true });
    gate.resolve();
    expect(await Promise.all(requests)).toEqual([true, true, true, true]);
    expect(s.data()).toEqual({
      schemaVersion: 1, profiles: { desktop: { galleryCardSize: 'huge', gallerySort: 'author', galleryTheme: 'sepia' } },
    });
    expect(service.snapshot()).toMatchObject({ theme: 'sepia', cardSize: 'huge', sort: 'author', saving: false });
    service.dispose();
  });

  it('rolls back only a failed size while a queued theme still succeeds', async () => {
    const s = memoryStorage(withCardSize(withTheme(undefined, 'desktop', 'light'), 'desktop', 'small'));
    const update = s.storage.update;
    s.storage.update = vi.fn().mockRejectedValueOnce(new Error('private detail')).mockImplementation(update);
    const service = new PreferencesService(s.storage, 'desktop');
    await service.load();
    expect(await Promise.all([service.setCardSize('huge'), service.setTheme('sepia')])).toEqual([false, true]);
    expect(service.snapshot()).toMatchObject({ cardSize: 'small', theme: 'sepia', error: 'save', saving: false });
    expect(await service.setCardSize('large')).toBe(true);
    expect(service.snapshot()).toMatchObject({ cardSize: 'large', theme: 'sepia', error: undefined });
    service.dispose();
  });

  it('rolls back only a failed theme while a queued size still succeeds', async () => {
    const s = memoryStorage(withTheme(undefined, 'desktop', 'light'));
    const update = s.storage.update;
    s.storage.update = vi.fn().mockRejectedValueOnce(new Error('private detail')).mockImplementation(update);
    const service = new PreferencesService(s.storage, 'desktop');
    await service.load();
    expect(await Promise.all([service.setTheme('sepia'), service.setCardSize('small')])).toEqual([false, true]);
    expect(service.snapshot()).toMatchObject({ theme: 'light', cardSize: 'small', error: 'save', saving: false });
    service.dispose();
  });

  it('loads a saved theme without overwriting a size requested before the initial read', async () => {
    const s = memoryStorage(withTheme(undefined, 'desktop', 'sepia'));
    const gate = deferred();
    const read = s.storage.read;
    s.storage.read = vi.fn(async () => {
      await gate.promise;
      return read();
    });
    const service = new PreferencesService(s.storage, 'desktop');
    const writing = service.setCardSize('huge');
    gate.resolve();
    expect(await writing).toBe(true);
    expect(service.snapshot()).toMatchObject({ theme: 'sepia', cardSize: 'huge', loading: false });
    service.dispose();
  });
});
