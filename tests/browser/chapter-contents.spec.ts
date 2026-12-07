import { expect, test, type Page } from '@playwright/test';
import { chapter, makeReaderEpub } from '../fixtures/reader';

const longTitle = 'Очень длинное название главы для проверки переноса строки в узком оглавлении';
const nestedTitle = 'Ёлочный раздел';
const lastSection = 26;

async function openBook(page: Page, sectionTitle = (section: number) => `Section ${section}`): Promise<void> {
  await page.goto('/');
  const entries = Array.from({ length: lastSection }, (_, index) =>
    `<li><a href="Text/one.xhtml#section-${index + 1}">${sectionTitle(index + 1)}</a></li>`).join('');
  const contents = chapter(`
    <nav xmlns:epub="http://www.idpf.org/2007/ops" epub:type="toc">
      <ol>
        <li><a href="Text/one.xhtml">${longTitle}</a>
          <ol>
            ${entries}
            <li><a href="Text/one.xhtml#part">Nested part</a>
              <ol><li><a href="Text/one.xhtml#tree">${nestedTitle}</a></li></ol>
            </li>
          </ol>
        </li>
        <li><a href="Text/chapter%20two.xhtml">Second chapter</a></li>
      </ol>
    </nav>`);
  const sections = Array.from({ length: lastSection }, (_, index) =>
    `<h2 id="section-${index + 1}">Section ${index + 1}</h2><p>Reading text.</p>`).join('');
  const book = await makeReaderEpub({
    firstChapter: chapter(`<h1>First chapter</h1>${sections}
      <h2 id="part">Nested part</h2><p>Part introduction.</p>
      <h3 id="tree">${nestedTitle}</h3><p style="min-height: 650px">Nested reading text.</p>`),
    files: { 'OPS/nav.xhtml': contents },
  });
  await page.getByLabel('Выбрать EPUB').setInputFiles({
    name: 'outline.epub', mimeType: 'application/epub+zip', buffer: book,
  });
  await page.getByLabel('Язык').selectOption('en');
  await page.getByRole('button', { name: 'Read Offline test book', exact: true }).click();
  await expect(page.getByTestId('reader')).toHaveAttribute('aria-busy', 'false');
}

test('collapses branches, searches with е/ё and preserves the reading viewport', async ({ page }, testInfo) => {
  await openBook(page);
  const frame = page.locator('iframe');
  const readingPosition = () => frame.evaluate((element: HTMLIFrameElement) => ({
    width: element.clientWidth,
    height: element.clientHeight,
    scroll: element.contentWindow?.scrollY,
    textWidth: element.contentDocument?.body.clientWidth,
    pageScroll: element.ownerDocument.defaultView?.scrollY,
  }));
  const initialPosition = await readingPosition();
  const toggle = page.getByRole('button', { name: 'Contents', exact: true });
  await toggle.press('Enter');

  const panel = page.getByRole('navigation', { name: 'Contents', exact: true });
  const search = panel.getByRole('searchbox', { name: 'Search sections' });
  const rootDisclosure = panel.getByRole('button', { name: new RegExp(`^(Expand|Collapse) ${longTitle}$`) });
  const root = panel.getByRole('button', { name: longTitle, exact: true });
  await expect(search).toBeFocused();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(root).toHaveAttribute('aria-current', 'location');
  await expect(rootDisclosure).toHaveAttribute('aria-expanded', 'false');
  await expect(panel.getByRole('button', { name: 'Section 1', exact: true })).toHaveCount(0);
  await rootDisclosure.click();
  await expect(rootDisclosure).toHaveAttribute('aria-expanded', 'true');
  await expect(panel.getByRole('button', { name: 'Section 1', exact: true })).toBeVisible();

  await search.fill('ЕЛОЧНЫЙ');
  await expect(root).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Nested part', exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: nestedTitle, exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Second chapter', exact: true })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Section 1', exact: true })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('contents-wide.png') });
  await search.fill('no such section');
  await expect(panel.getByRole('status')).toHaveText('No matching sections.');
  await panel.getByRole('button', { name: 'Clear search', exact: true }).click();
  await expect(rootDisclosure).toHaveAttribute('aria-expanded', 'true');

  expect(await readingPosition()).toEqual(initialPosition);
  await search.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(toggle).toBeFocused();
  expect(await readingPosition()).toEqual(initialPosition);
});

test('reveals and scrolls to the active nested anchor and fits a narrow reader', async ({ page }, testInfo) => {
  await openBook(page);
  const toggle = page.getByRole('button', { name: 'Contents', exact: true });
  await toggle.click();
  const panel = page.getByRole('navigation', { name: 'Contents', exact: true });
  const frame = page.frameLocator('iframe');
  const search = panel.getByRole('searchbox', { name: 'Search sections' });
  await expect(panel).toBeFocused();
  await expect(search).not.toBeFocused();
  await frame.locator('#tree').evaluate(element => {
    const view = element.ownerDocument.defaultView;
    view?.scrollTo(0, view.scrollY + element.getBoundingClientRect().top);
  });
  const current = panel.getByRole('button', { name: nestedTitle, exact: true });
  await expect(current).toHaveAttribute('aria-current', 'location');
  await expect(panel.getByRole('button', { name: `Collapse ${longTitle}` })).toHaveAttribute('aria-expanded', 'true');
  await expect(panel.getByRole('button', { name: 'Collapse Nested part', exact: true })).toHaveAttribute('aria-expanded', 'true');
  const currentIsInView = () => current.evaluate(element => {
    const pane = element.closest('[data-testid="contents-scroll"]');
    if (!pane) return false;
    const bounds = pane.getBoundingClientRect();
    const row = element.getBoundingClientRect();
    return pane.scrollTop > 0 && row.top >= bounds.top && row.bottom <= bounds.bottom;
  });
  await expect.poll(currentIsInView).toBe(true);
  const pane = panel.getByTestId('contents-scroll');
  const readScroll = () => frame.locator('body').evaluate(element => element.ownerDocument.defaultView?.scrollY);
  const readingOffset = await readScroll();
  await pane.evaluate(element => { element.scrollTop = 0; });
  await expect(search).toBeInViewport();
  await search.fill('section 1');
  await expect(current).toHaveCount(0);
  await panel.getByRole('button', { name: 'Show current section' }).click();
  await expect(search).toHaveValue('');
  await expect(current).toBeFocused();
  await expect.poll(currentIsInView).toBe(true);
  expect(await readScroll()).toBe(readingOffset);
  await page.screenshot({ path: testInfo.outputPath('contents-current-wide.png') });

  await page.setViewportSize({ width: 320, height: 660 });
  await expect.poll(() => panel.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await search.fill(longTitle);
  const title = panel.getByRole('button', { name: longTitle, exact: true });
  const titleWraps = await title.evaluate(element => {
    const row = element.parentElement?.getBoundingClientRect();
    const label = element.getBoundingClientRect();
    return Boolean(row && label.right <= row.right && label.height > 42);
  });
  expect(titleWraps).toBe(true);
  await search.fill('елочный');
  await expect(current).toHaveAttribute('aria-current', 'location');
  await expect(current).toBeInViewport({ ratio: 0.98 });
  await page.screenshot({ path: testInfo.outputPath('contents-narrow.png') });
  await current.click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByTestId('reader')).toHaveAttribute('aria-busy', 'false');
  await expect.poll(() => frame.locator('#tree').evaluate(element => element.getBoundingClientRect().top)).toBeLessThan(24);
  await toggle.click();
  await expect(current).toHaveAttribute('aria-current', 'location');
});

test('keeps contents rows and search field readable under host control styles', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 384, height: 960 });
  const firstSectionTitle = 'Раздел 1. Почему длинное название должно занимать несколько строк и помещаться целиком';
  await openBook(page, section => section === 1 ? firstSectionTitle : `Section ${section}`);
  await page.addStyleTag({
    content: `
      button { height: 30px; white-space: nowrap; }
      button:not(.clickable-icon) { background-color: #343434; box-shadow: inset 0 0 0 1px #444; }
      input[type='search'] { background-color: #343434; border-radius: 8px; }
      input[type='search']:focus { box-shadow: 0 0 0 2px #555; }
    `,
  });
  await page.getByRole('button', { name: 'Contents', exact: true }).click();
  const panel = page.getByRole('navigation', { name: 'Contents', exact: true });
  await panel.getByRole('button', { name: `Expand ${longTitle}`, exact: true }).click();
  const current = panel.getByRole('button', { name: longTitle, exact: true });
  const next = panel.getByRole('button', { name: firstSectionTitle, exact: true });
  const search = panel.getByRole('searchbox', { name: 'Search sections' });

  const linesFit = await next.evaluate(element => {
    const range = element.ownerDocument.createRange();
    range.selectNodeContents(element);
    const lines = Array.from(range.getClientRects());
    const row = element.getBoundingClientRect();
    return lines.length > 1 && lines.every(line => line.top >= row.top && line.bottom <= row.bottom);
  });
  expect(linesFit).toBe(true);
  await expect(next).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(next).toHaveCSS('box-shadow', 'none');
  await expect(search).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(current).toHaveAttribute('aria-current', 'location');
  await expect(current).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  const currentFill = await current.evaluate(element => getComputedStyle(element).backgroundColor);
  await current.hover();
  await expect(current).toHaveCSS('background-color', currentFill);
  await search.focus();
  await expect(search).toHaveCSS('box-shadow', 'none');
  expect(await panel.evaluate(element => getComputedStyle(element).getPropertyValue('--no-tooltip').trim())).toBe('true');
  await page.screenshot({ path: testInfo.outputPath('contents-with-host-controls.png') });
});
