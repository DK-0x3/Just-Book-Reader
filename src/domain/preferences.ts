import type { BookSort } from './library';
import type { ReaderSettings } from './reader-settings';

export const interfaceLanguages = ['auto', 'ru', 'en'] as const;
export type InterfaceLanguage = (typeof interfaceLanguages)[number];
export const galleryThemes = ['obsidian', 'dark', 'light', 'sepia', 'eink'] as const;
export type GalleryTheme = (typeof galleryThemes)[number];
export const galleryCardSizes = ['small', 'medium', 'large', 'xlarge', 'huge'] as const;
export type GalleryCardSize = (typeof galleryCardSizes)[number];
export type DeviceProfile = 'desktop' | 'mobile';
export type PreferencesData = Record<string, unknown>;

export function isInterfaceLanguage(value: unknown): value is InterfaceLanguage {
  return interfaceLanguages.some(language => language === value);
}

export function isGalleryTheme(value: unknown): value is GalleryTheme {
  return galleryThemes.some(theme => theme === value);
}

export function isGalleryCardSize(value: unknown): value is GalleryCardSize {
  return galleryCardSizes.some(size => size === value);
}

export function isGallerySort(value: unknown): value is BookSort {
  return value === 'title' || value === 'author';
}

export interface GalleryAppearance {
  readonly language: InterfaceLanguage;
  readonly theme: GalleryTheme;
  readonly cardSize: GalleryCardSize;
}

export interface PreferencesStorage {
  read(): Promise<unknown>;
  /** Apply a validated merge to the latest stored document. */
  update(change: (data: unknown) => PreferencesData): Promise<void>;
}

export interface DevicePreferences extends GalleryAppearance {
  readonly sort: BookSort;
  readonly reader: ReaderSettings;
}

export interface PreferencesSnapshot extends DevicePreferences {
  readonly loading: boolean;
  readonly saving: boolean;
  readonly error?: 'load' | 'save';
}
