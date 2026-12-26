import type { BookFile } from '../domain/library';
import type { DeviceProfile, PreferencesData } from '../domain/preferences';
import { MAX_CFI_LENGTH, type ReadingPosition } from '../domain/reader';
import { isRecord, profileData, validatePreferences, withSettings } from './preferences';

function isReadingPosition(value: unknown): value is PreferencesData & ReadingPosition {
  return isRecord(value)
    && typeof value.fingerprint === 'string'
    && /^(sha256:[a-f0-9]{64}|stat:\d+:-?\d+(?:\.\d+)?)$/.test(value.fingerprint)
    && typeof value.cfi === 'string'
    && value.cfi.length <= MAX_CFI_LENGTH
    && /^epubcfi\(.+\)$/.test(value.cfi)
    && (value.progress === undefined
      || (typeof value.progress === 'number' && Number.isFinite(value.progress)
        && value.progress >= 0 && value.progress <= 100))
    && (value.fileSize === undefined
      || (typeof value.fileSize === 'number' && Number.isSafeInteger(value.fileSize) && value.fileSize >= 0))
    && (value.fileMtime === undefined || (typeof value.fileMtime === 'number' && Number.isFinite(value.fileMtime)));
}

function positions(data: unknown, profile: DeviceProfile): PreferencesData {
  const value = profileData(validatePreferences(data), profile).readingPositions;
  if (value === undefined) return {};
  if (!isRecord(value)) throw new Error('invalid-reading-positions');
  return value;
}

export function progressFor(book: BookFile, position?: ReadingPosition): number | undefined {
  if (position?.fileSize === book.size && position.fileMtime === book.mtime) return position.progress;
}

export function readPosition(data: unknown, profile: DeviceProfile, path: string): ReadingPosition | undefined {
  const position = positionForPath(positions(data, profile), path);
  return position && publicPosition(position);
}

export function readPositions(data: unknown, profile: DeviceProfile): ReadonlyMap<string, ReadingPosition> {
  const result = new Map<string, ReadingPosition>();
  for (const [path, value] of Object.entries(positions(data, profile))) {
    if (!isReadingPosition(value)) throw new Error('invalid-reading-position');
    result.set(path, publicPosition(value));
  }
  return result;
}

function publicPosition({ fingerprint, cfi, progress, fileSize, fileMtime }: ReadingPosition): ReadingPosition {
  return {
    fingerprint,
    cfi,
    ...(progress === undefined ? {} : { progress }),
    ...(fileSize === undefined ? {} : { fileSize }),
    ...(fileMtime === undefined ? {} : { fileMtime }),
  };
}

function positionForPath(entries: PreferencesData, path: string): (PreferencesData & ReadingPosition) | undefined {
  if (!Object.prototype.hasOwnProperty.call(entries, path)) return undefined;
  const value = entries[path];
  if (!isReadingPosition(value)) throw new Error('invalid-reading-position');
  return value;
}

export function withPosition(
  data: unknown,
  profile: DeviceProfile,
  path: string,
  position: ReadingPosition,
): PreferencesData {
  if (!path || !isReadingPosition(position)) throw new Error('invalid-reading-position');
  const entries = positions(data, profile);
  const previous = { ...positionForPath(entries, path) };
  if (previous.fingerprint !== position.fingerprint || previous.cfi !== position.cfi) delete previous.progress;
  if (previous.fingerprint !== position.fingerprint) {
    delete previous.fileSize;
    delete previous.fileMtime;
  }
  return withSettings(data, profile, {
    readingPositions: {
      ...entries,
      [path]: { ...previous, ...position },
    },
  });
}
