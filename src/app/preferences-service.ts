import type { BookSort } from '../domain/library';
import {
  isGalleryCardSize,
  isGallerySort,
  isGalleryTheme,
  isInterfaceLanguage,
  type DeviceProfile,
  type DevicePreferences,
  type GalleryCardSize,
  type GalleryTheme,
  type InterfaceLanguage,
  type PreferencesData,
  type PreferencesSnapshot,
  type PreferencesStorage,
} from '../domain/preferences';
import { defaultReaderSettings, type ReaderSettings } from '../domain/reader-settings';
import type { ReadingPosition, ReadingStore } from '../domain/reader';
import {
  parseReaderSettings,
  readCardSize,
  readLanguage,
  readReaderSettings,
  readSort,
  readTheme,
  withCardSize,
  withLanguage,
  withReaderSettings,
  withSort,
  withTheme,
} from './preferences';
import { readPosition, readPositions, withPosition } from './reading-positions';

type PreferenceKey = keyof DevicePreferences;
type ReadingPositionListener = (path: string, position: ReadingPosition) => void;

const defaultDevicePreferences: DevicePreferences = {
  language: 'auto',
  theme: 'obsidian',
  cardSize: 'medium',
  sort: 'title',
  reader: defaultReaderSettings,
};

/** One host owns this queue; views only subscribe and request changes. */
export class PreferencesService {
  private state: PreferencesSnapshot = {
    ...defaultDevicePreferences,
    loading: true,
    saving: false,
  };
  private listeners = new Set<(value: PreferencesSnapshot) => void>();
  private readingListeners = new Set<ReadingPositionListener>();
  private loading?: Promise<void>;
  private writeQueue = Promise.resolve();
  private pendingWriteCount = 0;
  private confirmed = defaultDevicePreferences;
  private latestRequestIds: Record<PreferenceKey, number> = { language: 0, theme: 0, cardSize: 0, sort: 0, reader: 0 };
  private loadErrors = new Set<PreferenceKey>();
  private saveErrors = new Set<PreferenceKey>();
  private disposed = false;
  readonly readingStore: ReadingStore = {
    loadAll: async () => {
      await this.writeQueue;
      return readPositions(await this.storage.read(), this.profile);
    },
    load: async path => {
      await this.writeQueue;
      return readPosition(await this.storage.read(), this.profile, path);
    },
    save: (path, position) => {
      if (this.disposed) return Promise.reject(new Error('preferences-closed'));
      const write = this.writeQueue.then(async () => {
        let saved: ReadingPosition | undefined;
        await this.storage.update(data => {
          const updated = withPosition(data, this.profile, path, position);
          saved = readPosition(updated, this.profile, path);
          return updated;
        });
        if (saved) for (const listener of this.readingListeners) listener(path, saved);
      });
      this.writeQueue = write.catch(() => {});
      return write;
    },
  };

  constructor(private storage: PreferencesStorage, readonly profile: DeviceProfile) {}

  snapshot(): PreferencesSnapshot {
    return this.state;
  }

  subscribe(listener: (value: PreferencesSnapshot) => void): () => void {
    if (this.disposed) return () => {};
    this.listeners.add(listener);
    listener(this.state);
    return () => {
      this.listeners.delete(listener);
    };
  }

  subscribeReadingPositions(listener: ReadingPositionListener): () => void {
    if (this.disposed) return () => {};
    this.readingListeners.add(listener);
    return () => {
      this.readingListeners.delete(listener);
    };
  }

  load(): Promise<void> {
    return this.loading ??= this.read().then(() => {});
  }

  refresh(): Promise<ReadonlyMap<string, ReadingPosition>> {
    const requests = { ...this.latestRequestIds };
    const refresh = this.writeQueue.then(async () => {
      await this.load();
      const data = await this.read(requests);
      return readPositions(data, this.profile);
    });
    this.writeQueue = refresh.then(() => {}, () => {});
    return refresh;
  }

  private async read(requests?: Record<PreferenceKey, number>): Promise<unknown> {
    try {
      const data = await this.storage.read();
      this.loadErrors.clear();
      let language = defaultDevicePreferences.language;
      try {
        language = readLanguage(data, this.profile);
      } catch {
        this.loadErrors.add('language');
      }
      let reader = defaultDevicePreferences.reader;
      let sort = defaultDevicePreferences.sort;
      try {
        reader = readReaderSettings(data, this.profile);
      } catch {
        this.loadErrors.add('reader');
      }
      try {
        sort = readSort(data, this.profile);
      } catch {
        this.loadErrors.add('sort');
      }
      if ((Object.keys(reader) as (keyof ReaderSettings)[]).every(key => reader[key] === this.state.reader[key])) {
        reader = this.state.reader;
      }
      this.confirmed = {
        language,
        theme: readTheme(data, this.profile),
        cardSize: readCardSize(data, this.profile),
        sort,
        reader,
      };
      const pending = (key: PreferenceKey) => this.latestRequestIds[key] !== (requests?.[key] ?? 0);
      this.publish({
        ...this.state,
        language: pending('language') ? this.state.language : this.confirmed.language,
        theme: pending('theme') ? this.state.theme : this.confirmed.theme,
        cardSize: pending('cardSize') ? this.state.cardSize : this.confirmed.cardSize,
        sort: pending('sort') ? this.state.sort : this.confirmed.sort,
        reader: pending('reader') ? this.state.reader : this.confirmed.reader,
        loading: false,
        error: this.preferenceError(),
      });
      return data;
    } catch (error) {
      this.publish({ ...this.state, loading: false, error: 'load' });
      if (requests) throw error;
    }
  }

  setLanguage(language: InterfaceLanguage): Promise<boolean> {
    if (!isInterfaceLanguage(language)) return Promise.resolve(false);
    return this.update('language', language, data => withLanguage(data, this.profile, language));
  }

  setTheme(theme: GalleryTheme): Promise<boolean> {
    if (!isGalleryTheme(theme)) return Promise.resolve(false);
    return this.update('theme', theme, data => withTheme(data, this.profile, theme));
  }

  setCardSize(cardSize: GalleryCardSize): Promise<boolean> {
    if (!isGalleryCardSize(cardSize)) return Promise.resolve(false);
    return this.update('cardSize', cardSize, data => withCardSize(data, this.profile, cardSize));
  }

  setSort(sort: BookSort): Promise<boolean> {
    if (!isGallerySort(sort)) return Promise.resolve(false);
    return this.update('sort', sort, data => withSort(data, this.profile, sort));
  }

  setReaderSettings(settings: ReaderSettings): Promise<boolean> {
    let validated: ReaderSettings;
    try {
      validated = parseReaderSettings(settings);
    } catch {
      return Promise.resolve(false);
    }
    return this.update('reader', validated, data => withReaderSettings(data, this.profile, validated));
  }

  private preferenceError(): PreferencesSnapshot['error'] {
    if (this.saveErrors.size) return 'save';
    return this.loadErrors.size ? 'load' : undefined;
  }

  private update<Key extends PreferenceKey>(
    key: Key,
    value: DevicePreferences[Key],
    change: (data: unknown) => PreferencesData,
  ): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false);
    const requestId = ++this.latestRequestIds[key];
    this.pendingWriteCount++;
    this.saveErrors.delete(key);
    this.publish({
      ...this.state,
      [key]: value,
      saving: true,
      error: this.preferenceError(),
    });
    const write = this.writeQueue.then(async () => {
      await this.load();
      let saved = false;
      try {
        await this.storage.update(change);
        this.loadErrors.delete(key);
        this.confirmed = { ...this.confirmed, [key]: value };
        saved = true;
      } catch {
        if (requestId === this.latestRequestIds[key]) {
          this.saveErrors.add(key);
          this.publish({ ...this.state, [key]: this.confirmed[key] });
        }
      } finally {
        this.pendingWriteCount--;
        this.publish({
          ...this.state,
          saving: this.pendingWriteCount > 0,
          error: this.preferenceError(),
        });
      }
      return saved;
    });
    this.writeQueue = write.then(() => {});
    return write;
  }

  flush(): Promise<void> {
    return this.writeQueue;
  }

  dispose(): void {
    this.disposed = true;
    this.listeners.clear();
    this.readingListeners.clear();
  }

  private publish(value: PreferencesSnapshot): void {
    this.state = value;
    if (!this.disposed) for (const listener of this.listeners) listener(value);
  }
}
