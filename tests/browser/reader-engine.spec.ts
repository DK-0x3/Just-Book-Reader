import { expect, test } from '@playwright/test';
import { chapter, makeReaderEpub } from '../fixtures/reader';

for (const navigation of ['nav', 'ncx', 'missing', 'broken'] as const) {
  test(`opens ${navigation} navigation and round-trips chapter links and CFI offline`, async ({ page }) => {
    await page.goto('/');
    const bytes = [...await makeReaderEpub({ navigation })];
    const result = await page.evaluate(async bytes => {
      const modulePath = '/src/infrastructure/epub/reader-engine.ts';
      const { ReaderEngine } = await import(modulePath);
      const reader = await ReaderEngine.open(new Uint8Array(bytes).buffer, new AbortController().signal);
      try {
        const html = await reader.chapter(0);
        const document = new DOMParser().parseFromString(html, 'application/xhtml+xml');
        const text = document.querySelector('#one')?.firstChild;
        if (!text) throw new Error('Missing chapter text');
        const range = document.createRange();
        range.setStart(text, 1);
        range.setEnd(text, 5);
        const cfi = reader.cfi(range, 0);
        return {
          title: reader.title,
          labels: reader.chapters.map((chapter: {
            label: string;
          }) => chapter.label),
          depths: reader.toc.map((entry: {
            depth: number;
          }) => entry.depth),
          target: reader.target('chapter%20two.xhtml#two'),
          text: reader.range(cfi, document).toString(),
          index: reader.indexFromCfi(cfi),
          link: document.querySelector('a')?.getAttribute('data-jbr-target'),
          href: document.querySelector('a')?.getAttribute('href'),
          html,
        };
      } finally {
        reader.destroy();
      }
    }, bytes);
    expect(result.title).toBe('Offline test book');
    expect(result.labels).toEqual(['nav', 'ncx'].includes(navigation) ? ['First chapter', 'Second chapter'] : ['1', '2']);
    expect(result.depths).toEqual(['nav', 'ncx'].includes(navigation) ? [0, 1] : [0, 0]);
    expect(result.target).toEqual({ index: 1, fragment: 'two' });
    expect(result.index).toBe(0);
    expect(result.link).toBe('https://jbr.invalid/OPS/Text/chapter%20two.xhtml#two');
    expect(result.href).toBeNull();
    expect(result.text).toBe('lpha');
    expect(result.html).toContain('Content-Security-Policy');
  });
}

test('indexes table text at the same CFIs when HTML inserts column and row groups', async ({ page }) => {
  await page.goto('/');
  const firstChapter = chapter(
    `<p>${'a'.repeat(1_024)}</p><table><col/> <!-- column --> <col/>
      <tr><td id="row-a">${'b'.repeat(2_048)}</td></tr>
      <tr><td id="row-b">${'c'.repeat(2_048)}</td></tr></table><p id="after">${'d'.repeat(1_024)}</p>`,
  );
  const bytes = [...await makeReaderEpub({
    firstChapter,
    files: { 'OPS/Text/chapter two.xhtml': chapter('') },
  })];
  const result = await page.evaluate(async ({ bytes, firstChapter }) => {
    const modulePath = '/src/infrastructure/epub/reader-engine.ts';
    const { ReaderEngine } = await import(modulePath) as typeof import('../../src/infrastructure/epub/reader-engine');
    const reader = await ReaderEngine.open(new Uint8Array(bytes).buffer, new AbortController().signal);
    try {
      const parser = new DOMParser();
      const implicit = parser.parseFromString(firstChapter, 'text/html');
      const prepared = parser.parseFromString(await reader.chapter(0), 'text/html');
      const points = [
        ['row-a', 0], ['row-a', 1_792], ['row-b', 0], ['row-b', 1_792], ['after', 0],
      ] as const;
      const cfis = (document: Document) => points.map(([id, offset]) => {
        const text = document.getElementById(id)?.firstChild;
        if (!text) throw new Error('Missing fixture text');
        const range = document.createRange();
        range.setStart(text, offset);
        range.collapse(true);
        return reader.cfi(range, 0);
      });
      await reader.indexProgress();
      const positions = cfis(prepared);
      return {
        originalPositions: cfis(implicit),
        positions,
        percentages: positions.map(cfi => reader.progress(cfi)?.percent),
      };
    } finally {
      reader.destroy();
    }
  }, { bytes, firstChapter });
  expect(result.positions).toEqual(result.originalPositions);
  expect(result.percentages).toEqual([17, 46, 50, 79, 83]);
});

test('prepared chapter executes no scripts and requests no remote resources in a sandbox', async ({ page }) => {
  const remote: string[] = [];
  await page.route('https://example.invalid/**', route => {
    remote.push(route.request().url());
    return route.abort();
  });
  await page.route('https://jbr.invalid/**', route => {
    remote.push(route.request().url());
    return route.abort();
  });
  await page.goto('/');
  const bytes = [...await makeReaderEpub({
    firstChapter: chapter(
      '<p id="one" onclick="parent.compromised=true">Safe text</p><a href="chapter%20two.xhtml#two">Next</a><svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><a xlink:href="chapter%20two.xhtml#two"><text x="0" y="20">SVG next</text></a></svg><script>parent.compromised=true</script><img src="https://example.invalid/image.png" onerror="parent.compromised=true"/><iframe src="https://example.invalid/frame"/><a href="javascript:parent.compromised=true">Unsafe</a>',
      '<link rel="stylesheet" href="https://example.invalid/style.css"/><meta http-equiv="refresh" content="0;url=https://example.invalid/refresh"/><style>p{background:u\\72l(https://example.invalid/escaped.png)}</style>',
    )
  })];
  await page.evaluate(async bytes => {
    const modulePath = '/src/infrastructure/epub/reader-engine.ts';
    const { ReaderEngine } = await import(modulePath);
    const reader = await ReaderEngine.open(new Uint8Array(bytes).buffer, new AbortController().signal);
    const frame = document.createElement('iframe');
    frame.id = 'reader-security-test';
    frame.setAttribute('sandbox', 'allow-same-origin');
    frame.srcdoc = await reader.chapter(0);
    Object.assign(window, {
      readerSecurityCleanup: () => {
        frame.remove();
        reader.destroy();
      }
    });
    document.body.append(frame);
  }, bytes);
  const frame = page.frameLocator('#reader-security-test');
  await expect(frame.locator('#one')).toHaveText('Safe text');
  await expect(frame.locator('script, iframe, form, object, embed, [onclick], [onerror]')).toHaveCount(0);
  await expect(frame.getByRole('link')).toHaveText(['Next', 'SVG next']);
  await expect(frame.locator('a[href], a[*|href]')).toHaveCount(0);
  await frame.getByRole('link', { name: 'Next', exact: true }).click();
  await frame.getByRole('link', { name: 'SVG next', exact: true }).click();
  await expect(frame.locator('#one')).toHaveText('Safe text');
  await expect(page.locator('#reader-security-test')).toHaveAttribute('sandbox', 'allow-same-origin');
  expect(await page.evaluate(() => (window as unknown as {
    compromised?: boolean;
  }).compromised)).toBeUndefined();
  expect(remote).toEqual([]);
  await page.evaluate(() => (window as unknown as {
    readerSecurityCleanup(): void;
  }).readerSecurityCleanup());
});
