/*
 * Reads an Excel workbook (.xlsx) in the browser, without a library: an .xlsx
 * file is a zip of XML parts. Returns the rows of the first sheet that has a
 * URL in it, one line per row with the cells separated by tabs, the same text
 * as copying the cells from the spreadsheet. Linked cells give their link.
 */

const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/** The entries of a zip file: name -> { method, size, offset }. */
function zipEntries(buf) {
  const v = new DataView(buf);
  let eocd = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i -= 1) {
    if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not an Excel workbook');
  const count = v.getUint16(eocd + 10, true);
  let p = v.getUint32(eocd + 16, true);
  const names = new TextDecoder();
  const entries = new Map();
  for (let n = 0; n < count && v.getUint32(p, true) === 0x02014b50; n += 1) {
    const nameLen = v.getUint16(p + 28, true);
    const name = names.decode(new Uint8Array(buf, p + 46, nameLen));
    entries.set(name, {
      method: v.getUint16(p + 10, true),
      size: v.getUint32(p + 20, true),
      offset: v.getUint32(p + 42, true),
    });
    p += 46 + nameLen + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  return entries;
}

/** One part of the zip as text, or '' when it isn't there. */
async function readPart(buf, entries, name) {
  const e = entries.get(name);
  if (!e) return '';
  const v = new DataView(buf);
  const start = e.offset + 30 + v.getUint16(e.offset + 26, true) + v.getUint16(e.offset + 28, true);
  const data = new Uint8Array(buf, start, e.size);
  if (e.method === 0) return new TextDecoder().decode(data);
  if (e.method !== 8) throw new Error('the workbook uses an unsupported compression');
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Response(stream).text();
}

const xml = (text) => new DOMParser().parseFromString(text, 'application/xml');
const all = (node, tag) => [...node.getElementsByTagNameNS('*', tag)];
const child = (node, tag) => [...node.children].find((c) => c.localName === tag);

/** Relationship id -> target path, resolved against the part's folder. */
function rels(text, folder) {
  const map = new Map();
  if (!text) return map;
  all(xml(text), 'Relationship').forEach((r) => {
    const target = r.getAttribute('Target') || '';
    const mode = r.getAttribute('TargetMode');
    map.set(r.getAttribute('Id'), mode === 'External' ? target : new URL(target, `https://x/${folder}`).pathname.slice(1));
  });
  return map;
}

/** The text of a shared string or inline string, without phonetic guides. */
const stringText = (si) => all(si, 't').filter((t) => t.parentNode.localName !== 'rPh').map((t) => t.textContent).join('');

const COL = (ref) => [...ref.replace(/\d+$/, '')].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;

function sheetRows(doc, shared, links) {
  const linkAt = new Map();
  all(doc, 'hyperlink').forEach((h) => {
    const target = links.get(h.getAttributeNS(REL_NS, 'id'));
    if (target) linkAt.set(h.getAttribute('ref').split(':')[0], target);
  });
  return all(doc, 'row').map((row) => {
    const cells = [];
    all(row, 'c').forEach((c, i) => {
      const ref = c.getAttribute('r') || '';
      const t = c.getAttribute('t');
      const raw = child(c, 'v')?.textContent ?? '';
      let value = raw;
      if (t === 's') value = shared[Number(raw)] ?? '';
      else if (t === 'inlineStr') value = child(c, 'is') ? stringText(child(c, 'is')) : '';
      // a linked cell: its link, unless the cell already shows a URL
      const formula = child(c, 'f')?.textContent.match(/HYPERLINK\(\s*"([^"]+)"/i)?.[1];
      const link = linkAt.get(ref) || formula;
      if (link && !/^\s*https?:\/\//i.test(value)) value = link;
      cells[ref ? COL(ref) : i] = String(value).replace(/\s+/g, ' ').trim();
    });
    return [...cells].map((x) => x ?? '').join('\t').trim();
  }).filter(Boolean);
}

/** The page list in an .xlsx file, as text. */
export async function xlsxToText(file) {
  const buf = await file.arrayBuffer();
  const entries = zipEntries(buf);
  const book = await readPart(buf, entries, 'xl/workbook.xml');
  if (!book) throw new Error('not an Excel workbook');
  const bookRels = rels(await readPart(buf, entries, 'xl/_rels/workbook.xml.rels'), 'xl/');
  const sharedXml = await readPart(buf, entries, 'xl/sharedStrings.xml');
  const shared = sharedXml ? all(xml(sharedXml), 'si').map(stringText) : [];
  const sheets = all(xml(book), 'sheet')
    .filter((s) => (s.getAttribute('state') || 'visible') === 'visible')
    .map((s) => bookRels.get(s.getAttributeNS(REL_NS, 'id')))
    .filter(Boolean);
  let first = '';
  // eslint-disable-next-line no-restricted-syntax
  for (const path of sheets) {
    const folder = path.replace(/[^/]+$/, '');
    // eslint-disable-next-line no-await-in-loop
    const [sheetXml, relXml] = await Promise.all([
      readPart(buf, entries, path),
      readPart(buf, entries, `${folder}_rels/${path.slice(folder.length)}.rels`),
    ]);
    const text = sheetRows(xml(sheetXml), shared, rels(relXml, folder)).join('\n');
    if (/https?:\/\/|localhost[:/]|127\.0\.0\.1|\b[\w-]+(\.[\w-]+)+\//i.test(text)) return text;
    first = first || text;
  }
  return first;
}
