export const readingScopes = ['chapters', 'book'] as const;
export const readingNavigations = ['pages', 'scroll'] as const;
export const readerAlignments = ['left', 'justify', 'center', 'right'] as const;
export const readerFonts = ['default', 'serif', 'sans', 'mono'] as const;

export const textWidths = [60, 70, 80, 90, 100] as const;
export const textWidthLimits = { min: 20, max: 240 } as const;

export function validTextWidth(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value)
    && value >= textWidthLimits.min && value <= textWidthLimits.max;
}

export interface ReaderSettings {
  readonly textWidth: number;
  readonly scope: (typeof readingScopes)[number];
  readonly navigation: (typeof readingNavigations)[number];
  readonly alignment: (typeof readerAlignments)[number];
  readonly font: (typeof readerFonts)[number];
  readonly fontSize: number;
  readonly lineHeight: number;
  readonly margin: number;
}

export const defaultReaderSettings: ReaderSettings = {
  textWidth: 80,
  scope: 'chapters',
  navigation: 'scroll',
  alignment: 'left',
  font: 'default',
  fontSize: 18,
  lineHeight: 1.7,
  margin: 28,
};

export const typographyLimits = {
  fontSize: { min: 12, max: 36, step: 1 },
  lineHeight: { min: 1.2, max: 2.4, step: 0.1 },
  margin: { min: 0, max: 64, step: 4 },
} as const;

export type TypographySetting = keyof typeof typographyLimits;

export function isReadingScope(value: unknown): value is ReaderSettings['scope'] {
  return readingScopes.some(scope => scope === value);
}

export function isReadingNavigation(value: unknown): value is ReaderSettings['navigation'] {
  return readingNavigations.some(navigation => navigation === value);
}

export function isReaderAlignment(value: unknown): value is ReaderSettings['alignment'] {
  return readerAlignments.some(alignment => alignment === value);
}

export function isReaderFont(value: unknown): value is ReaderSettings['font'] {
  return readerFonts.some(font => font === value);
}

export function validTypographyValue(key: TypographySetting, value: unknown): value is number {
  const { min, max } = typographyLimits[key];
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
    && (key === 'lineHeight' || Number.isInteger(value));
}
