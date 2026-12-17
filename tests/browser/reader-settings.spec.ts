import { expect, test, type FrameLocator, type Page } from '@playwright/test';
import type { ReaderSettings } from '../../src/domain/reader-settings';
import { chapter, makeReaderEpub } from '../fixtures/reader';

const totalChapters = 6;
const preferencesKey = 'just-book-reader-preferences';

function makeBook(brokenChapter?: number): Promise<Buffer> {
  const numbers = Array.from({ length: totalChapters }, (_, index) => index + 1);
  const files = Object.fromEntries(numbers.map(number => {
    const path = `OPS/${number}.xhtml`;
    if (number === brokenChapter) return [path, '<broken-chapter />'];
    const paragraphs = Array.from({ length: number === 1 ? 26 : 4 }, (_, index) =>
      `<p id="paragraph-${index}" style="text-align: center">Paragraph ${number}.${index}. ${'Offline reading test with words that can wrap. '.repeat(7)}</p>`);
    return [path, chapter(`<h1 id="chapter-${number}">Chapter ${number}</h1>${paragraphs.join('')}`)];
  }));
  return makeReaderEpub({ navigation: 'none', opf: `
    <package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="test">
      <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
        <dc:identifier id="test">settings-test</dc:identifier><dc:title>Settings test book</dc:title>
      </metadata>
      <manifest>${numbers.map(n => `<item id="c${n}" href="${n}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest>
      <spine>${numbers.map(n => `<itemref idref="c${n}"/>`).join('')}</spine>
    </package>`, files });
}

async function prepare(page: Page, url = '/', brokenChapter?: number): Promise<void> {
  await page.goto(url);
  await page.getByLabel('Язык').selectOption('en');
  await page.getByLabel('Choose EPUB').setInputFiles({
    name: 'settings-test.epub', mimeType: 'application/epub+zip', buffer: await makeBook(brokenChapter),
  });
}

async function openSettings(page: Page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function openReader(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Read Settings test book', exact: true }).click();
  await expect(page.getByTestId('reader')).toHaveAttribute('aria-busy', 'false');
  await expect(page.getByTestId('reader').getByRole('alert')).toHaveCount(0);
}

async function setReadingLayout(page: Page, scope: ReaderSettings['scope'], navigation: ReaderSettings['navigation']): Promise<void> {
  const settings = await openSettings(page);
  await settings.getByLabel('Reading scope', { exact: true }).selectOption(scope);
  await settings.getByLabel('Page navigation', { exact: true }).selectOption(navigation);
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
}

function chapterNavigation(page: Page) {
  return page.getByRole('navigation', { name: 'Chapter navigation', exact: true });
}

function finalChapterTextIsVisible(frame: FrameLocator): Promise<boolean> {
  return frame.locator('p').last().evaluate(element => {
    const document = element.ownerDocument;
    const view = document.defaultView;
    const text = element.lastChild;
    const end = text?.textContent?.trimEnd().length ?? 0;
    if (!view || !text || !end) return false;
    const range = document.createRange();
    range.setStart(text, end - 1);
    range.setEnd(text, end);
    const rect = range.getBoundingClientRect();
    return rect.left >= 0 && rect.right <= view.innerWidth && rect.top >= 0 && rect.bottom <= view.innerHeight;
  });
}

test('keeps the same paragraph when typography changes and across all four reading layouts', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 640 });
  await prepare(page);
  await openReader(page);
  const frame = page.frameLocator('iframe:visible');
  const paragraph = frame.locator('#paragraph-14');
  await paragraph.evaluate(element => {
    const view = element.ownerDocument.defaultView;
    view?.scrollTo(0, view.scrollY + element.getBoundingClientRect().top - 16);
  });
  const settings = await openSettings(page);
  await settings.getByLabel('Font', { exact: true }).selectOption('mono');
  await settings.getByRole('button', { name: 'Increase Text size', exact: true }).evaluate(element => {
    const button = element as HTMLButtonElement;
    button.click();
    button.click();
  });
  await settings.getByRole('button', { name: 'Increase Line spacing', exact: true }).click();
  await settings.getByRole('button', { name: 'Increase Margins', exact: true }).click();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(paragraph).toHaveCSS('font-size', '20px');
  await expect(paragraph).toHaveCSS('font-family', /monospace/);
  await expect(paragraph).toHaveCSS('line-height', '36px');
  await expect(frame.locator('body')).toHaveCSS('padding-top', '32px');
  await expect.poll(() => paragraph.evaluate(element => Math.abs(element.getBoundingClientRect().top - 16))).toBeLessThan(80);

  for (const scope of ['chapters', 'book'] as const) {
    await setReadingLayout(page, scope, 'pages');
    await expect(page.getByTestId('reader')).toHaveAttribute('aria-busy', 'false');
    await expect(frame.locator('body')).toHaveCSS('column-gap', '64px');
    await expect.poll(() => paragraph.evaluate(element => {
      const width = element.ownerDocument.defaultView?.innerWidth ?? 0;
      return [...element.getClientRects()].some(rect => rect.left >= 0 && rect.right <= width);
    })).toBe(true);
  }

  await setReadingLayout(page, 'book', 'scroll');
  await expect(page.getByTestId('reader')).toHaveAttribute('aria-busy', 'false');
  const continuous = page.getByTestId('continuous-scroll');
  await expect(continuous.frameLocator('iframe').first().locator('#paragraph-14')).toBeInViewport();
  await setReadingLayout(page, 'chapters', 'scroll');
  await expect(page.getByTestId('reader')).toHaveAttribute('aria-busy', 'false');
  await expect.poll(() => paragraph.evaluate(element => Math.abs(element.getBoundingClientRect().top - 16))).toBeLessThan(80);
});

test('turns pages across chapter boundaries and back to the last page of the previous chapter', async ({ page }) => {
  await page.setViewportSize({ width: 780, height: 640 });
  await prepare(page);
  await setReadingLayout(page, 'book', 'pages');
  await openReader(page);
  const frame = page.frameLocator('iframe:visible');
  const nav = chapterNavigation(page);
  const next = nav.getByRole('button', { name: 'Next page', exact: true });
  const previous = nav.getByRole('button', { name: 'Previous page', exact: true });
  const scrollX = () => frame.locator('body').evaluate(element => element.ownerDocument.defaultView?.scrollX ?? 0);
  await expect(previous).toBeDisabled();
  await next.click();
  await expect.poll(scrollX).toBeGreaterThan(0);
  for (let i = 0; i < 25 && !await frame.locator('#chapter-2').isVisible(); i++) {
    await next.click();
    await expect(page.getByTestId('reader')).toHaveAttribute('aria-busy', 'false');
  }
  await expect(frame.locator('#chapter-2')).toBeVisible();
  expect(await scrollX()).toBe(0);
  await previous.click();
  await expect(frame.locator('#chapter-1')).toBeVisible();
  await expect.poll(scrollX).toBeGreaterThan(0);
  await expect.poll(() => finalChapterTextIsVisible(frame)).toBe(true);
});

test('keeps pages inside a chapter and offers enabled edge controls on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await prepare(page, '/?device=mobile');
  await setReadingLayout(page, 'chapters', 'pages');
  await openReader(page);
  const frame = page.frameLocator('iframe:visible');
  const label = page.getByTestId('reader-chapter');
  const next = page.getByTestId('reader-next-edge');
  await expect(next).toHaveAccessibleName('Next page');
  const previous = page.getByTestId('reader-previous-edge');
  await expect(previous).toBeDisabled();
  await expect(next).toBeEnabled();
  await expect(next).toHaveCSS('opacity', '1');
  for (let i = 0; i < 35 && !await next.isDisabled(); i++) await next.click();
  await expect(next).toBeDisabled();
  await expect(previous).toBeEnabled();
  await expect.poll(() => finalChapterTextIsVisible(frame)).toBe(true);
  await page.keyboard.press('ArrowRight');
  await expect(label).toHaveText('1');
  await chapterNavigation(page).getByRole('button', { name: 'Next chapter', exact: true }).click();
  await expect(label).toHaveText('2');
  await expect(previous).toBeDisabled();
  await expect(frame.locator('#chapter-2')).toBeInViewport();
});

test('uses page and chapter shortcuts from the iframe and retains keyboard navigation while loading', async ({ page }) => {
  await page.setViewportSize({ width: 780, height: 640 });
  await prepare(page);
  await setReadingLayout(page, 'book', 'pages');
  await openReader(page);
  const frame = page.frameLocator('iframe:visible');
  const label = page.getByTestId('reader-chapter');
  const next = page.getByTestId('reader-next-edge');
  const iframeBounds = await page.locator('iframe:visible').boundingBox();
  if (!iframeBounds) throw new Error('Missing reading viewport');
  const { x, y, width, height } = iframeBounds;
  await page.mouse.move(x + width / 2, y + height / 2);
  await expect(next).toHaveCSS('opacity', '0');
  await page.mouse.move(x + width - 8, y + height / 2);
  await expect(next).toHaveCSS('opacity', '1');
  await page.mouse.move(x + width / 2, y + height / 2);
  for (let i = 0; i < 10 && !await next.evaluate(element => element === document.activeElement); i++) {
    await page.keyboard.press('Tab');
  }
  await expect(next).toBeFocused();
  await expect(next).toHaveCSS('opacity', '1');

  const body = frame.locator('body');
  const scrollX = () => body.evaluate(element => element.ownerDocument.defaultView?.scrollX ?? 0);
  const cancelled = await body.evaluate(element => ['wheel', 'touchmove'].map(type => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    element.dispatchEvent(event);
    return event.defaultPrevented;
  }));
  expect(cancelled).toEqual([true, true]);
  expect(await scrollX()).toBe(0);

  await page.mouse.click(x + width / 2, y + height / 2);
  expect(await page.evaluate(() => document.activeElement instanceof HTMLIFrameElement)).toBe(true);
  await page.keyboard.press('ArrowRight');
  await expect.poll(scrollX).toBeGreaterThan(0);
  await expect(label).toHaveText('1');
  await page.keyboard.press('Alt+ArrowRight');
  await expect(label).toHaveText('2');
  expect(await scrollX()).toBe(0);
  await page.keyboard.press('Alt+ArrowRight');
  await expect(label).toHaveText('3');

  const toolbarNext = chapterNavigation(page).getByRole('button', { name: 'Next page', exact: true });
  await toolbarNext.focus();
  await page.keyboard.press('Alt+ArrowRight');
  await expect(label).toHaveText('4');
  await expect(toolbarNext).toBeFocused();
});

test('applies each text alignment to book content and persists it across renderer changes', async ({ page }) => {
  await prepare(page);
  await openReader(page);
  const paragraph = page.frameLocator('iframe:visible').locator('#paragraph-0');
  await expect(paragraph).toHaveCSS('text-align', 'left');
  for (const alignment of ['justify', 'center', 'right'] as const) {
    const settings = await openSettings(page);
    await settings.getByLabel('Text alignment', { exact: true }).selectOption(alignment);
    await settings.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(paragraph).toHaveCSS('text-align', alignment);
  }
  await setReadingLayout(page, 'book', 'scroll');
  const continuous = page.getByTestId('continuous-scroll');
  await expect(continuous.frameLocator('iframe').first().locator('#paragraph-0')).toHaveCSS('text-align', 'right');
});

test('only mounts nearby chapters in continuous scroll and restores the position on reopening', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 640 });
  await prepare(page);
  await setReadingLayout(page, 'book', 'scroll');
  await openReader(page);
  const port = page.getByTestId('continuous-scroll');
  const chapterLabel = page.getByTestId('reader-chapter');
  const bounds = await port.boundingBox();
  if (!bounds) throw new Error('Missing scroll region');
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 60);
  await page.mouse.wheel(0, 240);
  await expect.poll(() => port.evaluate(element => element.scrollTop)).toBeGreaterThan(100);
  const loaded = () => port.locator('iframe').evaluateAll(elements => elements.flatMap(element => {
    const frame = element as HTMLIFrameElement;
    if (frame.style.visibility === 'hidden') return [];
    const header = frame.contentDocument?.querySelector('h1');
    return header ? [header.id] : [];
  }));
  for (let index = 2; index <= totalChapters; index++) {
    await expect.poll(loaded).toContain(`chapter-${index}`);
    if (index === 2) {
      await chapterNavigation(page).getByRole('button', { name: 'Next chapter', exact: true }).click();
    } else {
      await port.evaluate((element, index) => {
        const chapter = [...element.querySelectorAll('iframe')]
          .find(frame => frame.contentDocument?.getElementById(`chapter-${index}`));
        if (chapter) element.scrollTop += chapter.getBoundingClientRect().top - element.getBoundingClientRect().top + 5;
      }, index);
    }
    await expect(chapterLabel).toHaveText(String(index));
    expect(await port.locator('iframe').count()).toBeLessThanOrEqual(3);
  }
  await expect.poll(loaded).not.toContain('chapter-1');
  await page.getByRole('button', { name: 'Back to library', exact: true }).click();
  await openReader(page);
  await expect(chapterLabel).toHaveText(String(totalChapters));
  await expect.poll(loaded).toContain('chapter-5');
  await port.evaluate(element => { element.scrollTop = 0; });
  await expect(chapterLabel).toHaveText('5');
  await expect.poll(loaded).toContain('chapter-4');
});

test('ignores scroll events inside inactive continuous chapters', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 640 });
  await prepare(page);
  await setReadingLayout(page, 'book', 'scroll');
  await openReader(page);

  const port = page.getByTestId('continuous-scroll');
  const neighborHeading = port.frameLocator('iframe').nth(1).locator('#chapter-2');
  await expect(neighborHeading).toBeVisible();
  await page.clock.install();
  await page.clock.runFor(250);
  await neighborHeading.evaluate(heading => {
    heading.ownerDocument.defaultView?.dispatchEvent(new Event('scroll'));
  });
  await page.clock.runFor(250);

  await expect(page.getByTestId('reader-chapter')).toHaveText('1');
});

test('fits the settings dialog on mobile and keeps desktop and mobile settings separate', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 600 });
  await prepare(page, '/?device=mobile');
  let settings = await openSettings(page);
  await settings.getByLabel('Reading scope', { exact: true }).selectOption('book');
  await settings.getByLabel('Page navigation', { exact: true }).selectOption('pages');
  await settings.getByLabel('Text alignment', { exact: true }).selectOption('justify');
  await expect(settings.getByLabel('Reading scope', { exact: true })).toHaveValue('book');
  expect(await settings.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('reader-settings-mobile.png') });
  await settings.getByRole('button', { name: 'Close', exact: true }).press('Escape');
  await expect(settings).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeFocused();
  await prepare(page);
  settings = await openSettings(page);
  await expect(settings.getByLabel('Reading scope', { exact: true })).toHaveValue('chapters');
  await expect(settings.getByLabel('Page navigation', { exact: true })).toHaveValue('scroll');
  await expect(settings.getByLabel('Text alignment', { exact: true })).toHaveValue('left');
  await settings.getByLabel('Theme', { exact: true }).selectOption('sepia');
  await settings.getByLabel('Card size', { exact: true }).selectOption('large');
  await expect(page.getByTestId('library')).toHaveAttribute('data-theme', 'sepia');
  await expect(page.getByTestId('library')).toHaveAttribute('data-card-size', 'large');
  await prepare(page, '/?device=mobile');
  settings = await openSettings(page);
  await expect(settings.getByLabel('Reading scope', { exact: true })).toHaveValue('book');
  await expect(settings.getByLabel('Page navigation', { exact: true })).toHaveValue('pages');
  await expect(settings.getByLabel('Text alignment', { exact: true })).toHaveValue('justify');
  await expect(settings.getByLabel('Theme', { exact: true })).toHaveValue('obsidian');
});

test('opens a legacy pages profile and preserves related data when saving independent settings', async ({ page }) => {
  const data = {
    schemaVersion: 1,
    keep: ['root'],
    profiles: {
      desktop: { readerSettings: { mode: 'pages', keep: true }, galleryTheme: 'sepia' },
      mobile: { readerSettings: { mode: 'scroll' } },
    },
  };
  await page.addInitScript(({ key, data }) => {
    if (window === window.top) localStorage.setItem(key, JSON.stringify(data));
  }, { key: preferencesKey, data });
  await prepare(page);
  await openReader(page);
  await expect(page.getByTestId('reader-next-edge')).toBeEnabled();
  const settings = await openSettings(page);
  await expect(settings.getByLabel('Reading scope', { exact: true })).toHaveValue('book');
  await expect(settings.getByLabel('Page navigation', { exact: true })).toHaveValue('pages');
  const readPreferences = () => page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '{}'), preferencesKey);
  expect(await readPreferences()).toMatchObject(data);
  await settings.getByLabel('Reading scope', { exact: true }).selectOption('chapters');
  await expect.poll(readPreferences).toMatchObject({
    ...data,
    profiles: {
      ...data.profiles,
      desktop: {
        ...data.profiles.desktop,
        readerSettings: { scope: 'chapters', navigation: 'pages', alignment: 'left', keep: true },
      },
    },
  });
  expect((await readPreferences()).profiles.desktop.readerSettings).not.toHaveProperty('mode');
});

test('keeps the current chapter and scroll position when a continuous navigation fails', async ({ page }) => {
  await prepare(page, '/', 2);
  await setReadingLayout(page, 'book', 'scroll');
  await openReader(page);
  const port = page.getByTestId('continuous-scroll');
  const paragraph = port.frameLocator('iframe').first().locator('#paragraph-14');
  await paragraph.scrollIntoViewIfNeeded();
  const scrollOffset = () => port.evaluate(element => element.scrollTop);
  const before = await scrollOffset();
  expect(before).toBeGreaterThan(0);

  const reader = page.getByTestId('reader');
  await chapterNavigation(page).getByRole('button', { name: 'Next chapter', exact: true }).click();
  await expect(reader.getByRole('alert')).toHaveText(/Could not open/);
  await expect(paragraph).toBeInViewport();
  expect(await scrollOffset()).toBe(before);
});
