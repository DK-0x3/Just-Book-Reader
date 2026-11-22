import {
  isGalleryCardSize,
  isGalleryTheme,
  type DeviceProfile,
  type GalleryAppearance,
  type GalleryCardSize,
  type GalleryTheme,
  type PreferencesData,
  type PreferencesSnapshot,
  type PreferencesStorage,
} from '../domain/preferences';
import { readCardSize, readTheme, withCardSize, withTheme } from './preferences';
import type { ReadingStore } from '../domain/reader';
import { readPosition, withPosition } from './reading-positions';

type AppearanceKey = keyof GalleryAppearance;

/** One host owns this queue; views only subscribe and request changes. */
export class PreferencesService {
  private state: PreferencesSnapshot = {
    theme: 'obsidian',
    cardSize: 'medium',
    loading: true,
    saving: false,
  };
  private listeners = new Set<(value: PreferencesSnapshot) => void>();
  private loading?: Promise<void>;
  private writeQueue = Promise.resolve();
  private pendingWriteCount = 0;
  private confirmedAppearance: GalleryAppearance = { theme: 'obsidian', cardSize: 'medium' };
  private latestRequestIds: Record<AppearanceKey, number> = { theme: 0, cardSize: 0 };
  private saveErrors = new Set<AppearanceKey>();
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
      this.confirmedAppearance = {
        theme: readTheme(data, this.profile),
        cardSize: readCardSize(data, this.profile),
      };
      this.publish({
        ...this.state,
        theme: this.latestRequestIds.theme ? this.state.theme : this.confirmedAppearance.theme,
        cardSize: this.latestRequestIds.cardSize ? this.state.cardSize : this.confirmedAppearance.cardSize,
        loading: false,
        error: undefined,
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

  private update<Key extends AppearanceKey>(
    key: Key,
    value: GalleryAppearance[Key],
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
      error: this.saveErrors.size ? 'save' : undefined,
    });
    const write = this.writeQueue.then(async () => {
      await this.load();
      let saved = false;
      try {
        await this.storage.update(change);
        this.confirmedAppearance = { ...this.confirmedAppearance, [key]: value };
        saved = true;
      } catch {
        if (requestId === this.latestRequestIds[key]) {
          this.saveErrors.add(key);
          this.publish({ ...this.state, [key]: this.confirmedAppearance[key] });
        }
      } finally {
        this.pendingWriteCount--;
        this.publish({
          ...this.state,
          saving: this.pendingWriteCount > 0,
          error: this.saveErrors.size ? 'save' : undefined,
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
