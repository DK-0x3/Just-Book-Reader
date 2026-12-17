import { expect, test, type Page } from '@playwright/test';
import { makeEpub } from '../fixtures/epub';

const preferencesKey = 'just-book-reader-preferences';
const longTitle = 'Очень длинное название книги о путешествиях, удивительных открытиях и далёких мирах, которое полностью не помещается даже на большой карточке';
const sizes = [
  ['small', 'Маленькие'],
  ['medium', 'Средние'],
  ['large', 'Большие'],
  ['xlarge', 'Очень большие'],
  ['huge', 'Огромные'],
] as const;

async function chooseSize(page: Page, label: string): Promise<void> {
  await page.getByRole('combobox', { name: 'Размер карточек', exact: true }).click();
  await page.getByRole('option', { name: label, exact: true }).click();
}

async function loadBooks(page: Page): Promise<void> {
  const titles = [longTitle, 'Атлас', 'Название на несколько слов', 'Без пробелов'.repeat(18), 'Ещё одна книга', 'Шестая книга'];
  await page.getByLabel('Выбрать EPUB').setInputFiles(await Promise.all(titles.map(async (title, index) => ({
    name: `book-${index}.epub`,
    mimeType: 'application/epub+zip',
    buffer: await makeEpub({ title, authors: index === 1 ? [] : ['Очень длинное имя автора для проверки обрезания'], coverHref: null }),
  }))));
  await expect(page.getByTestId('book-card').getByRole('heading')).toHaveText(titles);
  await expect(page.getByTestId('index-progress')).toHaveCount(0);
}

async function expectTooltipWithinViewport(page: Page): Promise<void> {
  const tooltip = page.getByRole('tooltip');
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveText(longTitle);
  const bounds = await tooltip.boundingBox();
  const viewport = page.viewportSize();
  if (!bounds || !viewport) throw new Error('Missing tooltip or viewport bounds');
  expect(bounds.x).toBeGreaterThanOrEqual(7);
  expect(bounds.y).toBeGreaterThanOrEqual(7);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width - 7);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(viewport.height - 7);
}

test('all five sizes keep two title lines and one author line without reordering or rereading books', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.addInitScript(() => {
    Object.assign(window, { epubReadCount: 0 });
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function() {
      (window as unknown as {
        epubReadCount: number;
      }).epubReadCount++;
      return read.call(this);
    };
  });
  await page.goto('/');
  await expect(page.getByTestId('library')).toHaveAttribute('data-card-size', 'medium');
  await loadBooks(page);
  const initialOrder = await page.getByTestId('book-card').evaluateAll(cards => cards.map(card => card.getAttribute('data-book-path')));
  const initialReads = await page.evaluate(() => (window as unknown as {
    epubReadCount: number;
  }).epubReadCount);
  let previousWidth = 0;
  for (const [size, label] of sizes) {
    await chooseSize(page, label);
    await expect(page.getByTestId('library')).toHaveAttribute('data-card-size', size);
    const dimensions = await page.getByTestId('book-card').evaluateAll(cards => cards.map(card => {
      const title = card.querySelector('h2');
      const author = card.querySelector('[data-testid="book-author"]');
      const cover = card.querySelector('[data-testid="book-cover"]');
      if (!title || !author || !cover) throw new Error('Missing card text or cover');
      return {
        cardWidth: card.getBoundingClientRect().width,
        coverWidth: cover.getBoundingClientRect().width,
        coverHeight: cover.getBoundingClientRect().height,
        titleHeight: title.getBoundingClientRect().height,
        titleLineHeight: parseFloat(getComputedStyle(title).lineHeight),
        authorHeight: author.getBoundingClientRect().height,
        authorLineHeight: parseFloat(getComputedStyle(author).lineHeight),
        authorOffset: author.getBoundingClientRect().top - card.getBoundingClientRect().top,
      };
    }));
    expect(dimensions.length).toBe(6);
    const firstDimension = dimensions[0];
    if (!firstDimension) throw new Error('Missing first card');
    for (const dimension of dimensions) {
      expect(dimension.coverHeight / dimension.coverWidth).toBeCloseTo(1.5, 2);
      expect(dimension.titleHeight).toBeCloseTo(dimension.titleLineHeight * 2, 1);
      expect(dimension.authorHeight).toBeCloseTo(dimension.authorLineHeight, 1);
      expect(dimension.authorOffset).toBeCloseTo(firstDimension.authorOffset, 1);
    }
    expect(firstDimension.cardWidth).toBeGreaterThan(previousWidth);
    previousWidth = firstDimension.cardWidth;
    await expect(page.getByTestId('book-card').nth(1).getByTestId('book-author')).toHaveText('Без автора');
    expect(await page.getByTestId('book-card').evaluateAll(cards => cards.map(card => card.getAttribute('data-book-path')))).toEqual(initialOrder);
    await page.screenshot({ path: testInfo.outputPath(`cards-${size}.png`) });
  }
  expect(await page.evaluate(() => (window as unknown as {
    epubReadCount: number;
  }).epubReadCount)).toBe(initialReads);
});

test('sizes survive reload and view reopen independently for explicit desktop and mobile profiles', async ({ page }) => {
  await page.goto('/');
  const library = page.getByTestId('library');
  await chooseSize(page, 'Очень большие');
  await page.getByRole('combobox', { name: 'Тема', exact: true }).click();
  await page.getByRole('option', { name: 'Сепия', exact: true }).click();
  await page.getByRole('button', { name: 'Закрыть view', exact: true }).click();
  await page.getByRole('button', { name: 'Открыть view', exact: true }).click();
  await expect(library).toHaveAttribute('data-card-size', 'xlarge');
  await page.reload();
  await expect(library).toHaveAttribute('data-card-size', 'xlarge');
  await page.goto('/?device=mobile');
  await expect(library).toHaveAttribute('data-card-size', 'medium');
  await chooseSize(page, 'Маленькие');
  await page.reload();
  await expect(library).toHaveAttribute('data-card-size', 'small');
  for (const width of [320, 1440]) {
    await page.setViewportSize({ width, height: 850 });
    await expect(library).toHaveAttribute('data-device', 'mobile');
    await expect(library).toHaveAttribute('data-card-size', 'small');
  }
  await page.goto('/');
  await expect(library).toHaveAttribute('data-theme', 'sepia');
  await expect(library).toHaveAttribute('data-card-size', 'xlarge');
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '{}'), preferencesKey)).toEqual({
    schemaVersion: 1,
    profiles: { desktop: { galleryCardSize: 'xlarge', galleryTheme: 'sepia' }, mobile: { galleryCardSize: 'small' } },
  });
});

test('truncated titles expose hoverable keyboard tooltips with Escape, scroll, resize and unmount cleanup', async ({ page }) => {
  await page.addInitScript(() => {
    const listeners = new Map<EventTarget, Map<string, Set<EventListenerOrEventListenerObject>>>();
    const add = EventTarget.prototype.addEventListener;
    const remove = EventTarget.prototype.removeEventListener;
    function tracked(target: EventTarget, type: string): boolean {
      return (target === window || target === document || target === window.visualViewport)
        && ['keydown', 'scroll', 'resize'].includes(type);
    }
    EventTarget.prototype.addEventListener = function(type, listener, options) {
      if (listener && tracked(this, type)) {
        const events = listeners.get(this) ?? new Map<string, Set<EventListenerOrEventListenerObject>>();
        const handlers = events.get(type) ?? new Set<EventListenerOrEventListenerObject>();
        handlers.add(listener);
        events.set(type, handlers);
        listeners.set(this, events);
      }
      add.call(this, type, listener, options);
    };
    EventTarget.prototype.removeEventListener = function(type, listener, options) {
      if (listener && tracked(this, type)) listeners.get(this)?.get(type)?.delete(listener);
      remove.call(this, type, listener, options);
    };
    const observers = new Set<ResizeObserver>();
    const NativeResizeObserver = window.ResizeObserver;
    window.ResizeObserver = class extends NativeResizeObserver {
      override observe(target: Element, options?: ResizeObserverOptions): void {
        observers.add(this);
        super.observe(target, options);
      }
      override disconnect(): void {
        observers.delete(this);
        super.disconnect();
      }
    };
    Object.assign(window, {
      tooltipResources: () => ({
        listeners: [...listeners.values()].reduce((total, events) =>
          total + [...events.values()].reduce((count, handlers) => count + handlers.size, 0), 0),
        observers: observers.size,
      }),
    });
  });
  const resources = () => page.evaluate(() => (window as unknown as {
    tooltipResources(): {
      listeners: number;
      observers: number;
    };
  }).tooltipResources());
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 1024, height: 800 });
  await page.goto('/');
  await loadBooks(page);
  const card = page.getByTestId('book-card').first();
  const trigger = card.getByRole('button', { name: /^Читать книгу/ });
  const baselineResources = await resources();
  expect(await trigger.evaluate(element => getComputedStyle(element).getPropertyValue('--no-tooltip').trim())).toBe('true');
  await expect(trigger).toHaveAccessibleName(`Читать книгу «${longTitle}»`);
  await trigger.evaluate(button => {
    button.focus();
    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  await page.evaluate(() => new Promise<void>(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  }));
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await expect.poll(resources).toEqual(baselineResources);
  await page.getByRole('searchbox').focus();
  await trigger.focus();
  await expectTooltipWithinViewport(page);
  expect((await resources()).listeners).toBeGreaterThan(baselineResources.listeners);
  expect((await resources()).observers).toBe(baselineResources.observers + 1);
  await expect(trigger).toHaveAttribute('aria-describedby', await page.getByRole('tooltip').getAttribute('id') ?? 'missing');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect.poll(resources).toEqual(baselineResources);
  await page.getByRole('searchbox').focus();
  await page.mouse.move(1, 1);
  await card.hover();
  await expectTooltipWithinViewport(page);
  await page.getByRole('tooltip').hover();
  await expect(page.getByRole('tooltip')).toBeVisible();
  await page.mouse.move(1, 1);
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await trigger.focus();
  await expectTooltipWithinViewport(page);
  await page.evaluate(() => window.dispatchEvent(new Event('resize')));
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await page.getByRole('searchbox').focus();
  await trigger.focus();
  await expectTooltipWithinViewport(page);
  await page.evaluate(() => window.scrollBy(0, 40));
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await page.getByRole('searchbox').focus();
  await trigger.focus();
  await expectTooltipWithinViewport(page);
  await page.getByRole('button', { name: 'Закрыть view', exact: true }).click();
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await expect.poll(resources).toEqual(baselineResources);
  await page.evaluate(() => {
    window.dispatchEvent(new Event('resize'));
    window.dispatchEvent(new Event('scroll'));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  });
  await page.getByRole('button', { name: 'Открыть view', exact: true }).click();
  await expect(page.getByTestId('book-card')).toHaveCount(6);
  expect(errors).toEqual([]);
});

test('tooltips stay in a narrow desktop viewport and are absent for short titles and mobile profiles', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 650 });
  await page.goto('/');
  await loadBooks(page);
  await chooseSize(page, 'Огромные');
  const firstTrigger = page.getByTestId('book-card').first().getByRole('button', { name: /^Читать книгу/ });
  await firstTrigger.focus();
  await expectTooltipWithinViewport(page);
  await page.screenshot({ path: testInfo.outputPath('title-tooltip-320.png') });
  await page.keyboard.press('Escape');
  const shortTitle = page.getByTestId('book-card').nth(1);
  await shortTitle.getByRole('button', { name: /^Читать книгу/ }).focus();
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  for (const width of [320, 375, 736]) {
    await page.setViewportSize({ width, height: 850 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await page.goto('/?device=mobile');
  await loadBooks(page);
  await page.getByTestId('book-card').first().getByRole('button', { name: /^Читать книгу/ }).focus();
  await page.getByTestId('book-card').first().hover();
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await page.getByLabel('Язык').selectOption('en');
  await expect(page.getByRole('combobox', { name: 'Card size', exact: true })).toBeVisible();
  await expect(page.getByTestId('book-card').nth(1).getByTestId('book-author')).toHaveText('Unknown author');
});

test('a failed size save rolls back size, preserves the theme and allows retry', async ({ page }) => {
  await page.addInitScript(key => {
    if (!localStorage.getItem(key)) {
      localStorage.setItem(key, JSON.stringify({ schemaVersion: 1, profiles: { desktop: { galleryTheme: 'sepia', galleryCardSize: 'small', extra: 7 } } }));
    }
    const write = Storage.prototype.setItem;
    let failed = false;
    Storage.prototype.setItem = function(name, value) {
      if (name === key && !failed) {
        failed = true;
        throw new Error('private storage detail');
      }
      write.call(this, name, value);
    };
  }, preferencesKey);
  await page.goto('/');
  await chooseSize(page, 'Огромные');
  const library = page.getByTestId('library');
  await expect(library).toHaveAttribute('data-card-size', 'small');
  await expect(library).toHaveAttribute('data-theme', 'sepia');
  await expect(page.getByRole('alert')).toContainText('Не удалось сохранить настройки.');
  await expect(page.getByRole('combobox', { name: 'Размер карточек', exact: true })).toBeFocused();
  await chooseSize(page, 'Большие');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.reload();
  await expect(library).toHaveAttribute('data-card-size', 'large');
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '{}').profiles.desktop.extra, preferencesKey)).toBe(7);
});

test('an unsupported saved size cannot be replaced by changing size or theme', async ({ page }) => {
  const raw = JSON.stringify({ schemaVersion: 1, keep: true, profiles: { desktop: { galleryCardSize: 'future', galleryTheme: 'sepia' } } });
  await page.addInitScript(({ key, raw }) => localStorage.setItem(key, raw), { key: preferencesKey, raw });
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('Не удалось загрузить настройки.');
  await chooseSize(page, 'Маленькие');
  await expect(page.getByTestId('library')).toHaveAttribute('data-card-size', 'medium');
  await expect(page.getByRole('alert')).toContainText('Не удалось сохранить настройки.');
  await page.getByRole('combobox', { name: 'Тема', exact: true }).click();
  await page.getByRole('option', { name: 'Тёмная', exact: true }).click();
  await expect(page.getByTestId('library')).toHaveAttribute('data-theme', 'obsidian');
  expect(await page.evaluate(key => localStorage.getItem(key), preferencesKey)).toBe(raw);
});

test('cards without a saved position show unknown progress and keep file paths in details', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.goto('/');
  await loadBooks(page);
  const cards = page.getByTestId('book-card');
  await expect(cards.getByTestId('book-format')).toHaveText(Array(6).fill('EPUB'));
  await expect(cards.getByTestId('book-progress-placeholder')).toHaveText(Array(6).fill('—'));
  await expect(cards.getByRole('img', { name: 'Прогресс чтения пока недоступен', exact: true })).toHaveCount(6);
  await expect(cards.getByRole('progressbar')).toHaveCount(0);
  await expect(cards.getByText('book-0.epub', { exact: true })).toHaveCount(0);
  const details = cards.first().getByRole('button', { name: /^Сведения/ });
  await details.focus();
  await details.click();
  await expect(page.getByRole('dialog').getByText('book-0.epub', { exact: true })).toHaveCount(2);
  await page.keyboard.press('Escape');
  await page.getByLabel('Язык').selectOption('en');
  await expect(cards.getByRole('img', { name: 'Reading progress is not available yet', exact: true })).toHaveCount(6);
  expect(await page.evaluate(key => localStorage.getItem(key), preferencesKey)).toBeNull();
  for (const width of [375, 540]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`reference-cards-${width}.png`) });
  }
});
