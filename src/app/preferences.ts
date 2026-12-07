import {
  isGalleryCardSize,
  isGalleryTheme,
  type DeviceProfile,
  type GalleryCardSize,
  type GalleryTheme,
  type PreferencesData,
} from '../domain/preferences';
import {
  defaultReaderSettings,
  isReaderFont,
  isReadingMode,
  validTypographyValue,
  type ReaderSettings,
} from '../domain/reader-settings';

export function isRecord(value: unknown): value is PreferencesData {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function validatePreferences(data: unknown): PreferencesData {
  if (data === undefined) return { schemaVersion: 1 };
  if (
    !isRecord(data)
    || data.schemaVersion !== 1
    || (data.profiles !== undefined && !isRecord(data.profiles))
  ) {
    throw new Error('invalid-preferences');
  }
  return data;
}

export function profileData(data: PreferencesData, profile: DeviceProfile): PreferencesData {
  const profiles = data.profiles as PreferencesData | undefined;
  const settings = profiles?.[profile];
  if (settings === undefined) return {};
  if (!isRecord(settings)) throw new Error('invalid-profile');
  return settings;
}

export function readTheme(data: unknown, profile: DeviceProfile): GalleryTheme {
  const value = profileData(validatePreferences(data), profile).galleryTheme;
  if (value === undefined) return 'obsidian';
  if (!isGalleryTheme(value)) throw new Error('invalid-theme');
  return value;
}

export function readCardSize(data: unknown, profile: DeviceProfile): GalleryCardSize {
  const value = profileData(validatePreferences(data), profile).galleryCardSize;
  if (value === undefined) return 'medium';
  if (!isGalleryCardSize(value)) throw new Error('invalid-card-size');
  return value;
}

export function withSettings(data: unknown, profile: DeviceProfile, settings: PreferencesData): PreferencesData {
  const record = validatePreferences(data);
  readTheme(record, profile);
  readCardSize(record, profile);
  return {
    ...record,
    profiles: {
      ...(record.profiles as PreferencesData | undefined),
      [profile]: { ...profileData(record, profile), ...settings },
    },
  };
}

export function withTheme(data: unknown, profile: DeviceProfile, theme: GalleryTheme): PreferencesData {
  if (!isGalleryTheme(theme)) throw new Error('invalid-theme');
  return withSettings(data, profile, { galleryTheme: theme });
}

export function withCardSize(data: unknown, profile: DeviceProfile, cardSize: GalleryCardSize): PreferencesData {
  if (!isGalleryCardSize(cardSize)) throw new Error('invalid-card-size');
  return withSettings(data, profile, { galleryCardSize: cardSize });
}

export function parseReaderSettings(value: unknown): ReaderSettings {
  if (!isRecord(value)) throw new Error('invalid-reader-settings');
  const { mode, font, fontSize, lineHeight, margin } = value;
  if (
    !isReadingMode(mode)
    || !isReaderFont(font)
    || !validTypographyValue('fontSize', fontSize)
    || !validTypographyValue('lineHeight', lineHeight)
    || !validTypographyValue('margin', margin)
  ) {
    throw new Error('invalid-reader-settings');
  }
  return { mode, font, fontSize, lineHeight, margin };
}

function storedReaderSettings(value: unknown): ReaderSettings {
  if (value === undefined) return defaultReaderSettings;
  if (!isRecord(value)) throw new Error('invalid-reader-settings');
  return parseReaderSettings({ ...defaultReaderSettings, ...value });
}

export function readReaderSettings(data: unknown, profile: DeviceProfile): ReaderSettings {
  return storedReaderSettings(profileData(validatePreferences(data), profile).readerSettings);
}

export function withReaderSettings(data: unknown, profile: DeviceProfile, settings: ReaderSettings): PreferencesData {
  const previous = profileData(validatePreferences(data), profile).readerSettings;
  storedReaderSettings(previous);
  return withSettings(data, profile, {
    readerSettings: { ...(isRecord(previous) ? previous : {}), ...parseReaderSettings(settings) },
  });
}
