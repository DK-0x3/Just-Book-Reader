import JSZip from 'jszip';
import { coverPng } from './epub';

export function chapter(body: string, head = ''): string {
  return `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Chapter</title>${head}</head><body>${body}</body></html>`;
}

export interface ReaderEpubOptions {
  navigation?: 'nav' | 'ncx' | 'none' | 'missing' | 'broken';
  firstChapter?: string;
  opf?: string;
  container?: string;
  files?: Record<string, string | Uint8Array>;
}

export async function makeReaderEpub(options: ReaderEpubOptions = {}): Promise<Buffer> {
  const zip = new JSZip();
  const navigation = options.navigation ?? 'nav';
  const ncx = navigation === 'ncx';
  const manifestNavigation = ncx
    ? '<item id="toc" href="toc.ncx" media-type="application/x-dtbncx+xml"/>'
    : '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>';

  zip.file('mimetype', 'application/epub+zip');
  zip.file('META-INF/container.xml', options.container ?? `<container>
    <rootfiles>
      <rootfile full-path="OPS/package.opf" media-type="application/oebps-package+xml"/>
    </rootfiles>
  </container>`);
  zip.file('OPS/package.opf', options.opf ?? `<package
    xmlns="http://www.idpf.org/2007/opf"
    unique-identifier="book-id"
    version="${ncx ? '2.0' : '3.0'}"
  >
    <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
      <dc:identifier id="book-id">synthetic-reader</dc:identifier>
      <dc:title>Offline test book</dc:title>
      <dc:language>en</dc:language>
    </metadata>
    <manifest>
      ${navigation === 'none' ? '' : manifestNavigation}
      <item id="one" href="Text/one.xhtml" media-type="application/xhtml+xml"/>
      <item id="two" href="Text/chapter%20two.xhtml" media-type="application/xhtml+xml"/>
      <item id="css" href="Styles/main.css" media-type="text/css"/>
    </manifest>
    <spine${ncx ? ' toc="toc"' : ''}>
      <itemref idref="one"/>
      <itemref idref="two"/>
    </spine>
  </package>`);

  if (navigation === 'nav') {
    zip.file('OPS/nav.xhtml', chapter(`<nav xmlns:epub="http://www.idpf.org/2007/ops" epub:type="toc">
      <ol>
        <li>
          <a href="Text/one.xhtml#one">First chapter</a>
          <ol><li><a href="Text/chapter%20two.xhtml#two">Second chapter</a></li></ol>
        </li>
        <li><a href="https://example.invalid/">External</a></li>
        <li><a href="missing.xhtml">Missing</a></li>
      </ol>
    </nav>`));
  } else if (navigation === 'broken') {
    zip.file('OPS/nav.xhtml', '<broken');
  } else if (ncx) {
    zip.file('OPS/toc.ncx', `<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/">
      <navMap>
        <navPoint id="one">
          <navLabel><text>First chapter</text></navLabel>
          <content src="Text/one.xhtml#one"/>
          <navPoint id="two">
            <navLabel><text>Second chapter</text></navLabel>
            <content src="Text/chapter%20two.xhtml#two"/>
          </navPoint>
        </navPoint>
      </navMap>
    </ncx>`);
  }

  zip.file('OPS/Text/one.xhtml', options.firstChapter ?? chapter(
    '<p id="one">Alpha reading text.</p><a href="chapter%20two.xhtml#two">Next</a><img src="../Images/cover.png"/>',
    '<link rel="stylesheet" href="../Styles/main.css"/>',
  ));
  zip.file('OPS/Text/chapter two.xhtml', chapter('<p id="two">Beta reading text.</p><a href="one.xhtml#one">Back</a>'));
  zip.file('OPS/Images/cover.png', coverPng);
  zip.file('OPS/Styles/main.css', '@import "reset.css"; p { color: rgb(20, 30, 40); background-image: url("../Images/cover.png"); }');
  zip.file('OPS/Styles/reset.css', 'p { line-height: 1.5; }');
  for (const [path, data] of Object.entries(options.files ?? {})) zip.file(path, data);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

export function arrayBuffer(buffer: Buffer): ArrayBuffer {
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer;
}
