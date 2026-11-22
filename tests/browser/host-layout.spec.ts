import { expect, test } from '@playwright/test';
import { makeEpub } from '../fixtures/epub';

const title = 'Длинное название книги для проверки положения подсказки внутри смещённой панели приложения с ограниченной шириной';

for (const containment of ['contain: strict', 'transform: translateZ(0)']) {
  test(`popups use the host panel coordinates with ${containment}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto('/');
    await page.addStyleTag({
      content: `
      .dev-shell {
        position: absolute;
        left: 280px;
        top: 75px;
        width: 650px;
        height: 800px;
        min-height: 0;
        overflow: auto;
        border: 2px solid transparent;
        ${containment};
      }
    `,
    });
    await page.getByLabel('Выбрать EPUB').setInputFiles(await Promise.all([0, 1, 2].map(async index => ({
      name: `host-layout-${index}.epub`, mimeType: 'application/epub+zip',
      buffer: await makeEpub({ title, coverHref: null }),
    }))));
    const cards = page.getByTestId('book-card');
    await expect(cards.getByRole('heading')).toHaveText([title, title, title]);
    const card = cards.last();
    const host = await page.locator('.dev-shell').evaluate(element => {
      const bounds = element.getBoundingClientRect();
      return {
        top: bounds.top + element.clientTop,
        right: bounds.left + element.clientLeft + element.clientWidth,
        bottom: bounds.top + element.clientTop + element.clientHeight,
      };
    });
    for (const name of ['Тема', 'Размер карточек', 'Сортировать по']) {
      const select = page.getByRole('combobox', { name, exact: true });
      await select.click();
      const bounds = await select.boundingBox();
      const menu = await page.getByRole('listbox').boundingBox();
      if (!bounds || !menu) throw new Error('Missing select or popup bounds');
      expect(Math.abs(menu.x - bounds.x)).toBeLessThanOrEqual(2);
      expect(Math.abs(menu.y - bounds.y - bounds.height - 6)).toBeLessThanOrEqual(2);
      expect(menu.x + menu.width).toBeLessThanOrEqual(host.right - 8);
      await page.keyboard.press('Escape');
    }
    await card.hover();
    await expect(card).toHaveCSS('box-shadow', 'none');
    await expect(card.getByTestId('book-cover')).toHaveCSS('box-shadow', 'none');
    await expect(card.getByRole('button', { name: /^Читать книгу/ })).toHaveCSS('box-shadow', 'none');
    await page.mouse.move(1, 1);
    await card.getByRole('button', { name: /^Читать книгу/ }).focus();
    const tooltip = page.getByRole('tooltip');
    await expect(tooltip).toBeVisible();
    const bounds = await tooltip.boundingBox();
    const heading = await card.getByRole('heading').boundingBox();
    if (!bounds || !heading) throw new Error('Missing title or tooltip bounds');
    const expectedLeft = Math.min(heading.x, host.right - 8 - bounds.width);
    expect(Math.abs(bounds.x - expectedLeft)).toBeLessThanOrEqual(2);
    expect(bounds.y).toBeGreaterThanOrEqual(host.top + 8);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(host.bottom - 8);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(host.right - 8);
    await page.screenshot({ path: testInfo.outputPath('host-tooltip.png') });
  });
}
