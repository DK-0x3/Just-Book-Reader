import {
  isGalleryCardSize,
  isGalleryTheme,
  type DeviceProfile,
  type DevicePreferences,
  type GalleryCardSize,
  type GalleryTheme,
  type PreferencesData,
  type PreferencesSnapshot,
  type PreferencesStorage,
} from '../domain/preferences';
import { defaultReaderSettings, type ReaderSettings } from '../domain/reader-settings';
import type { ReadingStore } from '../domain/reader';
import {
  parseReaderSettings,
  readCardSize,
  readReaderSettings,
  readTheme,
  withCardSize,
  withReaderSettings,
  withTheme,
} from './preferences';
import { readPosition, withPosition } from './reading-positions';

type PreferenceKey = keyof DevicePreferences;

/** One host owns this queue; views only subscribe and request changes. */
export class PreferencesService {
  private state: PreferencesSnapshot = {
    theme: 'obsidian',
    cardSize: 'medium',
    reader: defaultReaderSettings,
    loading: true,
    saving: false,
  };
  private listeners = new Set<(value: PreferencesSnapshot) => void>();
  private loading?: Promise<void>;
  private writeQueue = Promise.resolve();
  private pendingWriteCount = 0;
  private confirmed: DevicePreferences = { theme: 'obsidian', cardSize: 'medium', reader: defaultReaderSettings };
  private latestRequestIds: Record<PreferenceKey, number> = { theme: 0, cardSize: 0, reader: 0 };
  private saveErrors = new Set<PreferenceKey>();
  private readerLoadFailed = false;
  private disposed = false;
  readonly readingStore: ReadingStore = {
    load: async path => {
      await this.writeQueue;
      return readPosition(await this.storage.read(), this.profile, path);
    },
    save: (path, position) => {
      if (this.disposed) return Promise.reject(new Error('preferences-closed'));
      const write = this.writeQueue.then(() => this.storage.update(data => withPosition(data, this.profile, path, position)));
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

  load(): Promise<void> {
    return this.loading ??= this.read();
  }

  private async read(): Promise<void> {
    try {
      const data = await this.storage.read();
      let reader = defaultReaderSettings;
      try {
        reader = readReaderSettings(data, this.profile);
      } catch {
        this.readerLoadFailed = true;
      }
      this.confirmed = {
        theme: readTheme(data, this.profile),
        cardSize: readCardSize(data, this.profile),
        reader,
      };
      this.publish({
        ...this.state,
        theme: this.latestRequestIds.theme ? this.state.theme : this.confirmed.theme,
        cardSize: this.latestRequestIds.cardSize ? this.state.cardSize : this.confirmed.cardSize,
        reader: this.latestRequestIds.reader ? this.state.reader : this.confirmed.reader,
        loading: false,
        error: this.preferenceError(),
      });
    } catch {
      this.publish({ ...this.state, loading: false, error: 'load' });
    }
  }

  setTheme(theme: GalleryTheme): Promise<boolean> {
    if (!isGalleryTheme(theme)) return Promise.resolve(false);
    return this.update('theme', theme, data => withTheme(data, this.profile, theme));
  }

  setCardSize(cardSize: GalleryCardSize): Promise<boolean> {
    if (!isGalleryCardSize(cardSize)) return Promise.resolve(false);
    return this.update('cardSize', cardSize, data => withCardSize(data, this.profile, cardSize));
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
    return this.readerLoadFailed ? 'load' : undefined;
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
        if (key === 'reader') this.readerLoadFailed = false;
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
  }

  private publish(value: PreferencesSnapshot): void {
    this.state = value;
    if (!this.disposed) for (const listener of this.listeners) listener(value);
  }
}
