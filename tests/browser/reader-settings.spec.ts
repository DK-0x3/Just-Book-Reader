import { expect, test, type Page } from '@playwright/test';
import { chapter, makeReaderEpub } from '../fixtures/reader';

const totalChapters = 6;

function makeBook(brokenChapter?: number): Promise<Buffer> {
  const numbers = Array.from({ length: totalChapters }, (_, index) => index + 1);
  const files = Object.fromEntries(numbers.map(number => {
    const path = `OPS/${number}.xhtml`;
    if (number === brokenChapter) return [path, '<broken-chapter />'];
    const paragraphs = Array.from({ length: number === 1 ? 26 : 4 }, (_, index) =>
      `<p id="paragraph-${index}">Paragraph ${number}.${index}. ${'Offline reading test with words that can wrap. '.repeat(7)}</p>`);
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

async function openReader(page: Page, mode = 'chapters'): Promise<void> {
  await page.getByRole('button', { name: 'Read Settings test book', exact: true }).click();
  await expect(page.getByTestId('reader')).toHaveAttribute('data-reading-mode', mode);
  await expect(page.getByTestId('reader')).toHaveAttribute('aria-busy', 'false');
}

test('keeps the same paragraph when typography and reading mode change', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 640 });
  await prepare(page);
  await openReader(page);
  const frame = page.frameLocator('iframe:visible');
  const paragraph = frame.locator('#paragraph-14');
  await paragraph.evaluate(element => {
    const view = element.ownerDocument.defaultView;
    view?.scrollTo(0, view.scrollY + element.getBoundingClientRect().top - 16);
  });
  let settings = await openSettings(page);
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

  settings = await openSettings(page);
  await settings.getByLabel('Reading mode', { exact: true }).selectOption('pages');
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByTestId('reader')).toHaveAttribute('data-reading-mode', 'pages');
  await expect(page.getByTestId('reader')).toHaveAttribute('aria-busy', 'false');
  await expect(frame.locator('body')).toHaveCSS('column-gap', '64px');
  await expect.poll(() => paragraph.evaluate(element => {
    const width = element.ownerDocument.defaultView?.innerWidth ?? 0;
    return [...element.getClientRects()].some(rect => rect.left >= 0 && rect.right <= width);
  })).toBe(true);

  settings = await openSettings(page);
  await settings.getByLabel('Reading mode', { exact: true }).selectOption('scroll');
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByTestId('reader')).toHaveAttribute('data-reading-mode', 'scroll');
  await expect(page.getByTestId('reader')).toHaveAttribute('aria-busy', 'false');
  const continuous = page.getByTestId('continuous-scroll');
  await expect(continuous.frameLocator('iframe').first().locator('#paragraph-14')).toBeInViewport();
  settings = await openSettings(page);
  await settings.getByLabel('Reading mode', { exact: true }).selectOption('chapters');
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByTestId('reader')).toHaveAttribute('data-reading-mode', 'chapters');
  await expect(page.getByTestId('reader')).toHaveAttribute('aria-busy', 'false');
  await expect.poll(() => paragraph.evaluate(element => Math.abs(element.getBoundingClientRect().top - 16))).toBeLessThan(80);
});

test('turns pages across chapter boundaries and back to the last page of the previous chapter', async ({ page }) => {
  await page.setViewportSize({ width: 780, height: 640 });
  await prepare(page);
  const settings = await openSettings(page);
  await settings.getByLabel('Reading mode', { exact: true }).selectOption('pages');
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await openReader(page, 'pages');
  const frame = page.frameLocator('iframe:visible');
  const next = page.getByRole('button', { name: 'Next page', exact: true });
  const previous = page.getByRole('button', { name: 'Previous page', exact: true });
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
  await expect(frame.locator('#paragraph-25')).toBeInViewport();
});

test('only mounts nearby chapters in continuous scroll and restores the position on reopening', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 640 });
  await prepare(page);
  const settings = await openSettings(page);
  await settings.getByLabel('Reading mode', { exact: true }).selectOption('scroll');
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await openReader(page, 'scroll');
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
      await page.getByRole('button', { name: 'Next chapter', exact: true }).click();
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
  await openReader(page, 'scroll');
  await expect(chapterLabel).toHaveText(String(totalChapters));
  await expect.poll(loaded).toContain('chapter-5');
  await port.evaluate(element => { element.scrollTop = 0; });
  await expect(chapterLabel).toHaveText('5');
  await expect.poll(loaded).toContain('chapter-4');
});

test('ignores scroll events inside inactive continuous chapters', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 640 });
  await prepare(page);
  const settings = await openSettings(page);
  await settings.getByLabel('Reading mode', { exact: true }).selectOption('scroll');
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await openReader(page, 'scroll');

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
  await settings.getByLabel('Reading mode', { exact: true }).selectOption('scroll');
  await expect(settings.getByLabel('Reading mode', { exact: true })).toHaveValue('scroll');
  expect(await settings.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('reader-settings-mobile.png') });
  await settings.getByRole('button', { name: 'Close', exact: true }).press('Escape');
  await expect(settings).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeFocused();
  await prepare(page);
  settings = await openSettings(page);
  await expect(settings.getByLabel('Reading mode', { exact: true })).toHaveValue('chapters');
  await settings.getByLabel('Theme', { exact: true }).selectOption('sepia');
  await settings.getByLabel('Card size', { exact: true }).selectOption('large');
  await expect(page.getByTestId('library')).toHaveAttribute('data-theme', 'sepia');
  await expect(page.getByTestId('library')).toHaveAttribute('data-card-size', 'large');
  await prepare(page, '/?device=mobile');
  settings = await openSettings(page);
  await expect(settings.getByLabel('Reading mode', { exact: true })).toHaveValue('scroll');
  await expect(settings.getByLabel('Theme', { exact: true })).toHaveValue('obsidian');
});

test('keeps the current chapter and scroll position when a continuous navigation fails', async ({ page }) => {
  await prepare(page, '/', 2);
  const settings = await openSettings(page);
  await settings.getByLabel('Reading mode', { exact: true }).selectOption('scroll');
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await openReader(page, 'scroll');
  const port = page.getByTestId('continuous-scroll');
  const paragraph = port.frameLocator('iframe').first().locator('#paragraph-14');
  await paragraph.scrollIntoViewIfNeeded();
  const scrollOffset = () => port.evaluate(element => element.scrollTop);
  const before = await scrollOffset();
  expect(before).toBeGreaterThan(0);

  const reader = page.getByTestId('reader');
  await reader.getByRole('button', { name: 'Next chapter', exact: true }).click();
  await expect(reader.getByRole('alert')).toHaveText(/Could not open/);
  await expect(paragraph).toBeInViewport();
  expect(await scrollOffset()).toBe(before);
});
