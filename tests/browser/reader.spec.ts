import { expect, test, type Page } from '@playwright/test';
import { chapter, makeReaderEpub } from '../fixtures/reader';

const preferencesKey = 'just-book-reader-preferences';

function longChapter(version = 'Original'): string {
  return chapter('<h1>First chapter</h1><img src="../Images/cover.png"/>'
    + Array.from({ length: 100 }, (_, index) => `<p id="p${index}">${version} paragraph ${index}. `
      + 'Local offline reading text that wraps over several lines. '.repeat(8) + '</p>').join('')
    + '<a href="chapter%20two.xhtml#two">Continue</a>',
    '<link rel="stylesheet" href="../Styles/main.css"/>');
}

async function upload(page: Page, buffer: Buffer, name = 'reader.epub'): Promise<void> {
  await page.getByLabel('Choose EPUB').setInputFiles({ name, mimeType: 'application/epub+zip', buffer });
}

async function open(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Read Offline test book', exact: true }).click();
  await expect(page.getByTestId('reader')).toHaveAttribute('aria-busy', 'false');
  await expect(page.frameLocator('iframe').locator('body')).toBeVisible();
}

async function savedCfi(page: Page): Promise<string | undefined> {
  return page.evaluate(key => JSON.parse(localStorage.getItem(key) || '{}')
    .profiles?.desktop?.readingPositions?.['reader.epub']?.cfi, preferencesKey);
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Язык').selectOption('en');
});

test('reads local images and styles, navigates links and contents and returns focus to the card', async ({ page }, testInfo) => {
  const remote: string[] = [];
  await page.route(/^https:\/\/(jbr|example)\.invalid\//, route => {
    remote.push(route.request().url());
    return route.abort();
  });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await upload(page, await makeReaderEpub({
    firstChapter: chapter(
      '<p id="one" onclick="parent.readerCompromised=true">Alpha reading text.</p>'
      + '<a href="chapter%20two.xhtml#two">Next</a><img src="../Images/cover.png"/>'
      + '<script>parent.readerCompromised=true</script><img src="https://example.invalid/image.png"/>',
      '<link rel="stylesheet" href="../Styles/main.css"/>',
    )
  }));
  await open(page);
  const frame = page.frameLocator('iframe');
  await expect(page.locator('iframe')).toHaveAttribute('sandbox', 'allow-same-origin');
  await expect(frame.locator('script, [onclick]')).toHaveCount(0);
  await expect(frame.locator('#one')).toHaveText('Alpha reading text.');
  await expect(frame.locator('#one')).toHaveCSS('background-image', 'none');
  await expect(frame.locator('body')).toHaveCSS('background-color', await page.getByTestId('reader')
    .evaluate(element => getComputedStyle(element).backgroundColor));
  expect(await frame.locator('img[src^="blob:"]').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await expect(frame.locator('link[rel="stylesheet"]')).toHaveAttribute('href', /^blob:/);
  await expect(page.getByRole('button', { name: 'Previous chapter', exact: true })).toBeDisabled();
  await frame.getByRole('link', { name: 'Next', exact: true }).click();
  await expect(frame.locator('#two')).toHaveText('Beta reading text.');
  await expect(page.getByTestId('reader')).toHaveAttribute('aria-busy', 'false');
  await frame.getByRole('link', { name: 'Back', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(frame.locator('#one')).toBeVisible();
  await expect(page.getByTestId('reader')).toHaveAttribute('aria-busy', 'false');
  await page.getByRole('button', { name: 'Contents', exact: true }).click();
  const contents = page.getByRole('navigation', { name: 'Contents', exact: true });
  await contents.getByRole('button', { name: 'Expand First chapter', exact: true }).click();
  await contents.getByRole('button', { name: 'Second chapter', exact: true }).click();
  await expect(frame.locator('#two')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Next chapter', exact: true })).toBeDisabled();
  await page.screenshot({ path: testInfo.outputPath('reader-wide.png') });
  await page.getByRole('button', { name: 'Back to library', exact: true }).click();
  await expect(page.getByTestId('reader')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Read Offline test book', exact: true })).toBeFocused();
  expect(await savedCfi(page)).toMatch(/^epubcfi\(/);
  expect(remote).toEqual([]);
  expect(await page.evaluate(() => (window as unknown as {
    readerCompromised?: boolean;
  }).readerCompromised)).toBeUndefined();
  expect(errors).toEqual([]);
});

test('restores the same paragraph after reopen, resize, view close and page reload', async ({ page }, testInfo) => {
  const buffer = await makeReaderEpub({ firstChapter: longChapter() });
  await upload(page, buffer);
  await open(page);
  const frame = page.frameLocator('iframe');
  await frame.locator('#p40').evaluate(element => {
    const view = element.ownerDocument.defaultView;
    view?.scrollTo(0, view.scrollY + element.getBoundingClientRect().top - 16);
  });
  await expect.poll(() => frame.locator('#p40').evaluate(element => Math.abs(element.getBoundingClientRect().top - 16))).toBeLessThan(3);
  await expect.poll(() => savedCfi(page)).toMatch(/epubcfi\(/);
  await page.getByRole('button', { name: 'Back to library', exact: true }).click();
  await open(page);
  await expect.poll(() => frame.locator('#p40').evaluate(element => Math.abs(element.getBoundingClientRect().top - 16))).toBeLessThan(35);
  await page.setViewportSize({ width: 375, height: 800 });
  await expect.poll(() => frame.locator('#p40').evaluate(element => Math.abs(element.getBoundingClientRect().top - 16))).toBeLessThan(50);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const bounds = await page.locator('iframe').boundingBox();
  if (!bounds) throw new Error('Missing reading viewport');
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(800);
  await page.screenshot({ path: testInfo.outputPath('reader-narrow.png') });
  await page.getByRole('button', { name: 'Close view', exact: true }).click();
  await expect(page.getByTestId('library')).toHaveCount(0);
  await page.getByRole('button', { name: 'Open view', exact: true }).click();
  await open(page);
  await expect.poll(() => frame.locator('#p40').evaluate(element => Math.abs(element.getBoundingClientRect().top - 16))).toBeLessThan(50);
  await page.reload();
  await page.getByLabel('Язык').selectOption('en');
  await upload(page, buffer);
  await open(page);
  await expect.poll(() => frame.locator('#p40').evaluate(element => Math.abs(element.getBoundingClientRect().top - 16))).toBeLessThan(50);
});

test('starts over when contents at the same file path have been replaced', async ({ page }) => {
  await upload(page, await makeReaderEpub({ firstChapter: longChapter() }));
  await open(page);
  const frame = page.frameLocator('iframe');
  await frame.locator('#p30').evaluate(element => element.scrollIntoView());
  await page.getByRole('button', { name: 'Back to library', exact: true }).click();
  const previous = await page.evaluate(key => localStorage.getItem(key), preferencesKey);
  await upload(page, await makeReaderEpub({ firstChapter: longChapter('Replaced') }));
  await open(page);
  await expect(frame.locator('#p0')).toBeInViewport();
  expect(await frame.locator('body').evaluate(element => element.ownerDocument.defaultView?.scrollY)).toBeLessThan(40);
  await page.getByRole('button', { name: 'Back to library', exact: true }).click();
  expect(await page.evaluate(key => localStorage.getItem(key), preferencesKey)).not.toBe(previous);
});

test('captures a new position on page reload before the autosave delay expires', async ({ page }) => {
  const buffer = await makeReaderEpub({ firstChapter: longChapter() });
  await upload(page, buffer);
  await open(page);
  await page.frameLocator('iframe').locator('#p60').evaluate(element => {
    const view = element.ownerDocument.defaultView;
    view?.scrollTo(0, view.scrollY + element.getBoundingClientRect().top - 16);
  });
  await page.reload();
  await page.getByLabel('Язык').selectOption('en');
  await upload(page, buffer);
  await open(page);
  await expect.poll(() => page.frameLocator('iframe').locator('#p60')
    .evaluate(element => Math.abs(element.getBoundingClientRect().top - 16))).toBeLessThan(35);
});

test('keeps the reader open after a failed save, exposes retry and preserves the previous document', async ({ page }) => {
  await page.evaluate(() => {
    const set = Storage.prototype.setItem;
    Object.assign(window, { failReadingSave: false });
    Storage.prototype.setItem = function(key, value) {
      if (key === 'just-book-reader-preferences' && (window as unknown as {
        failReadingSave: boolean;
      }).failReadingSave) {
        throw new Error('private storage details');
      }
      set.call(this, key, value);
    };
  });
  await upload(page, await makeReaderEpub({ firstChapter: longChapter() }));
  await open(page);
  await page.getByRole('button', { name: 'Back to library', exact: true }).click();
  const previous = await page.evaluate(key => localStorage.getItem(key), preferencesKey);
  await open(page);
  await page.evaluate(() => {
    (window as unknown as {
      failReadingSave: boolean;
    }).failReadingSave = true;
  });
  await page.frameLocator('iframe').locator('#p20').evaluate(element => element.scrollIntoView());
  await page.getByRole('button', { name: 'Back to library', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Could not save your reading position.');
  await expect(page.getByTestId('reader')).toBeVisible();
  expect(await page.evaluate(key => localStorage.getItem(key), preferencesKey)).toBe(previous);
  await expect(page.getByText('private storage details')).toHaveCount(0);
  await page.evaluate(() => {
    (window as unknown as {
      failReadingSave: boolean;
    }).failReadingSave = false;
  });
  await page.getByRole('button', { name: 'Retry saving', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.getByRole('button', { name: 'Back to library', exact: true }).click();
  await expect(page.getByTestId('reader')).toHaveCount(0);
});

test('preserves future settings and allows an explicit exit without overwriting them', async ({ page }) => {
  const raw = '{"schemaVersion":99,"future":"keep"}';
  await page.evaluate(({ key, raw }) => localStorage.setItem(key, raw), { key: preferencesKey, raw });
  await upload(page, await makeReaderEpub());
  await open(page);
  await page.getByRole('button', { name: 'Back to library', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Could not save your reading position.');
  await page.getByRole('button', { name: 'Leave without saving', exact: true }).click();
  await expect(page.getByTestId('reader')).toHaveCount(0);
  expect(await page.evaluate(key => localStorage.getItem(key), preferencesKey)).toBe(raw);
});

test('closes during a delayed native read without reopening or displaying late errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await upload(page, await makeReaderEpub());
  await expect(page.getByTestId('book-card').getByRole('heading')).toHaveText('Offline test book');
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function() {
      return new Promise(resolve => {
        Object.assign(window, { finishReaderRead: () => read.call(this).then(resolve) });
      });
    };
  });
  await page.getByRole('button', { name: 'Read Offline test book', exact: true }).click();
  await expect(page.getByTestId('reader')).toHaveAttribute('aria-busy', 'true');
  await page.getByRole('button', { name: 'Back to library', exact: true }).click();
  await page.evaluate(async () => (window as unknown as {
    finishReaderRead(): Promise<void>;
  }).finishReaderRead());
  await expect(page.getByTestId('reader')).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('shows a safe opening error for an invalid EPUB and can return to the gallery', async ({ page }) => {
  await upload(page, Buffer.from('broken zip private contents'), 'broken.epub');
  await page.getByRole('button', { name: 'Read broken', exact: true }).click();
  await expect(page.getByTestId('reader').getByRole('alert')).toHaveText(/Could not open/);
  await expect(page.getByTestId('reader').getByText('private contents')).toHaveCount(0);
  await page.getByRole('button', { name: 'Back to library', exact: true }).click();
  await expect(page.getByTestId('reader')).toHaveCount(0);
});

test('a failed chapter does not stop capturing the current chapter position', async ({ page }) => {
  const buffer = await makeReaderEpub({
    firstChapter: longChapter(), files: {
      'OPS/Text/chapter two.xhtml': '<wrapper><head/><body><p>Wrong chapter root</p></body></wrapper>',
    }
  });
  await upload(page, buffer);
  await open(page);
  await page.getByRole('button', { name: 'Next chapter', exact: true }).click();
  await expect(page.getByTestId('reader').getByRole('alert')).toHaveText(/Could not open/);
  await page.frameLocator('iframe').locator('#p25').evaluate(element => {
    const view = element.ownerDocument.defaultView;
    view?.scrollTo(0, view.scrollY + element.getBoundingClientRect().top - 16);
  });
  await page.getByRole('button', { name: 'Back to library', exact: true }).click();
  await open(page);
  await expect.poll(() => page.frameLocator('iframe').locator('#p25')
    .evaluate(element => Math.abs(element.getBoundingClientRect().top - 16))).toBeLessThan(35);
});
