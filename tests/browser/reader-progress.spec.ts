import { expect, test, type Locator, type Page } from '@playwright/test';
import type { ReaderSettings } from '../../src/domain/reader-settings';
import { chapter, makeReaderEpub } from '../fixtures/reader';

const preferencesKey = 'just-book-reader-preferences';
const bookPath = 'progress.epub';

function story(id: string): string {
  return chapter(`<h1 id="${id}">Chapter ${id}</h1>` + Array.from({ length: 28 }, (_, index) =>
    `<p>Paragraph ${index}. ${'Offline reading text with words that wrap across lines. '.repeat(7)}</p>`).join(''));
}

function makeBook(firstChapter: string, lastChapter: string): Promise<Buffer> {
  return makeReaderEpub({ firstChapter, files: { 'OPS/Text/chapter two.xhtml': lastChapter } });
}

async function prepare(page: Page, buffer: Buffer): Promise<void> {
  await page.setViewportSize({ width: 800, height: 640 });
  await page.goto('/');
  await page.getByLabel('Язык').selectOption('en');
  await page.getByLabel('Choose EPUB').setInputFiles({ name: bookPath, mimeType: 'application/epub+zip', buffer });
}

async function setLayout(page: Page, scope: ReaderSettings['scope'], navigation: ReaderSettings['navigation']): Promise<void> {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByLabel('Reading scope', { exact: true }).selectOption(scope);
  await settings.getByLabel('Page navigation', { exact: true }).selectOption(navigation);
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
}

async function open(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Read Offline test book', exact: true }).click();
  await expect(page.getByTestId('reader')).toHaveAttribute('aria-busy', 'false');
}

async function percentOf(progress: Locator): Promise<number> {
  const percent = await progress.getAttribute('aria-valuenow');
  if (percent === null) throw new Error('Missing reading progress');
  return Number(percent);
}

const layouts = [
  ['chapters', 'scroll'], ['chapters', 'pages'], ['book', 'scroll'], ['book', 'pages'],
] as const;

for (const [scope, navigation] of layouts) {
  test(`shows whole-book progress and reaches the end with ${scope} and ${navigation}`, async ({ page }) => {
    const buffer = await makeBook(story('one'), story('two'));
    await prepare(page, buffer);
    await setLayout(page, scope, navigation);
    await open(page);
    const reader = page.getByTestId('reader');
    const progress = reader.getByRole('progressbar', { name: 'Whole-book progress', exact: true });
    await expect(progress).toHaveAttribute('aria-valuetext', /^Page 1 of [1-9]\d* · \d+%$/);
    expect(await percentOf(progress)).toBeLessThan(5);

    await reader.focus();
    await page.keyboard.press('Alt+ArrowRight');
    await expect(page.getByTestId('reader-chapter')).toHaveText('Second chapter');
    await expect.poll(() => percentOf(progress)).toBeGreaterThan(20);
    expect(await percentOf(progress)).toBeLessThan(80);

    const continuous = scope === 'book' && navigation === 'scroll';
    const port = page.getByTestId('continuous-scroll');
    const body = page.frameLocator('iframe:visible').locator('body');
    if (navigation === 'pages') {
      const next = reader.getByTestId('reader-next-edge');
      for (let turn = 0; turn < 30 && await next.isEnabled(); turn++) await page.keyboard.press('ArrowRight');
      await expect(next).toBeDisabled();
    } else if (continuous) {
      await port.evaluate(el => { el.scrollTop = el.scrollHeight; });
    } else {
      await body.evaluate(el => { el.ownerDocument.defaultView?.scrollTo(0, el.scrollHeight); });
    }
    await expect(progress).toHaveAttribute('aria-valuenow', '100');
    await expect(progress).toHaveAttribute('aria-valuetext', /^Page ([1-9]\d*) of \1 · 100%$/);

    const checkCard = scope === 'chapters' && navigation === 'scroll';
    const back = page.getByRole('button', { name: 'Back to library', exact: true });
    const card = page.getByTestId('book-card').getByRole('progressbar');
    if (checkCard) {
      const readScrollTop = () => body.evaluate(el => el.ownerDocument.defaultView?.scrollY ?? 0);
      const scrollTopAtEnd = await readScrollTop();
      await back.click();
      await expect(card).toHaveAttribute('aria-valuenow', '100');
      await open(page);
      await expect(progress).toBeVisible();
      await expect.poll(async () => Math.abs(await readScrollTop() - scrollTopAtEnd)).toBeLessThan(32);
    }

    const beforeMovingBack = await percentOf(progress);
    if (navigation === 'pages') {
      await page.keyboard.press('ArrowLeft');
    } else if (continuous) {
      await port.evaluate(el => { el.scrollTop -= el.clientHeight; });
    } else {
      await body.evaluate(el => {
        const view = el.ownerDocument.defaultView;
        if (view) view.scrollTo(0, view.scrollY - view.innerHeight);
      });
    }
    await expect.poll(() => percentOf(progress)).toBeLessThan(beforeMovingBack);
    if (checkCard) {
      const percent = await percentOf(progress);
      await back.click();
      await expect(card).toHaveAttribute('aria-valuenow', String(percent));
      const saved = await page.evaluate(({ key, path }) => JSON.parse(localStorage.getItem(key) || '{}')
        .profiles?.desktop?.readingPositions?.[path], { key: preferencesKey, path: bookPath });
      expect(saved).toMatchObject({ progress: percent, fileSize: buffer.byteLength, fileMtime: expect.any(Number) });
    }
  });
}

for (const [scope, navigation] of layouts) {
  test(`reaches the end when the final chapter fits in one viewport with ${scope} and ${navigation}`, async ({ page }) => {
    await prepare(page, await makeBook(story('one'), chapter('<p id="two">Brief ending.</p>')));
    await setLayout(page, scope, navigation);
    await open(page);
    const reader = page.getByTestId('reader');
    const progress = reader.getByRole('progressbar', { name: 'Whole-book progress', exact: true });
    await expect(progress).toBeVisible();
    await reader.focus();
    await page.keyboard.press('Alt+ArrowRight');
    await expect(page.getByTestId('reader-chapter')).toHaveText('Second chapter');
    await expect(progress).toHaveAttribute('aria-valuenow', '100');
    await page.keyboard.press('Alt+ArrowLeft');
    await expect(page.getByTestId('reader-chapter')).toHaveText('First chapter');
    await expect.poll(() => percentOf(progress)).toBeLessThan(5);
  });
}

test('shows progress as unavailable for an image-only EPUB while keeping it readable', async ({ page }) => {
  const image = chapter('<img src="../Images/cover.png" alt="Illustration"/>');
  await prepare(page, await makeBook(image, image));
  await open(page);
  const reader = page.getByTestId('reader');
  await expect(reader.getByText('Reading progress is unavailable.', { exact: true })).toBeVisible();
  await expect(reader.getByRole('progressbar')).toHaveCount(0);
  const pageImage = page.frameLocator('iframe:visible').getByRole('img', { name: 'Illustration' });
  await expect(pageImage).toBeVisible();
  await reader.getByRole('button', { name: 'Next chapter', exact: true }).click();
  await expect(page.getByTestId('reader-chapter')).toHaveText('Second chapter');
  await expect(pageImage).toBeVisible();
});
