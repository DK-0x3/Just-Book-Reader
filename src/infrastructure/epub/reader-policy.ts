export const READER_ORIGIN = 'https://jbr.invalid';
export const MAX_READER_XML_BYTES = 8 * 1024 * 1024;
export const MAX_READER_RESOURCE_BYTES = 16 * 1024 * 1024;
export const MAX_READER_TOTAL_BYTES = 128 * 1024 * 1024;
export const MAX_READER_ENTRIES = 10_000;
export const MAX_READER_XML_ELEMENTS = 100_000;
export const MAX_CSS_IMPORT_DEPTH = 6;
export const MAX_CSS_REFERENCES = 2_048;
export const MAX_TOC_DEPTH = 20;

export const READER_CSP = [
  'default-src \'none\'',
  'img-src blob:',
  'style-src \'unsafe-inline\' blob:',
  'font-src blob:',
  'script-src \'none\'',
  'connect-src \'none\'',
  'frame-src \'none\'',
  'object-src \'none\'',
  'form-action \'none\'',
  'base-uri \'none\'',
].join('; ');
