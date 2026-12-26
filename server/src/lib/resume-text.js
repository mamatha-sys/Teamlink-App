// Reads the words of a resume, only to notice when one resume is used for several people.
// It understands Word files and ordinary PDFs. For anything else (scans, protected files)
// it finds nothing, and only an identical file is noticed.
import { promisify } from 'node:util';
import zlib from 'node:zlib';

const LIMIT = 4 * 1024 * 1024; // unpacked, so a small file cannot fill the memory
const TABLE_LIMIT = 100_000;
const SKETCH = 200;
const MIN_LETTERS = 150;
const RUN = 15; // about three words
const inflate = promisify(zlib.inflate);
const inflateRaw = promisify(zlib.inflateRaw);

async function docxText(buf) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  let at = buf.readUInt32LE(end + 16);
  for (let left = buf.readUInt16LE(end + 10); left > 0; left -= 1) {
    const nameLength = buf.readUInt16LE(at + 28);
    if (buf.toString('latin1', at + 46, at + 46 + nameLength) === 'word/document.xml') {
      const local = buf.readUInt32LE(at + 42);
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(start, start + buf.readUInt32LE(at + 20));
      const xml = buf.readUInt16LE(at + 10) === 0 ? data : await inflateRaw(data, { maxOutputLength: LIMIT });
      return xml.toString('utf8').replace(/<[^<>]*>/g, '');
    }
    at += 46 + nameLength + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
  return '';
}

const literal = (s) => s.slice(1, -1).replace(/\\(?:([0-7]{1,3})|\r?\n|([\s\S]))/g, (_, octal, ch) => (octal ? String.fromCharCode(parseInt(octal, 8)) : !ch || 'nrtbf'.includes(ch) ? '' : ch));

// Many PDF writers number the letters of each font themselves and add a table back to real letters.
function letterTable(cmap) {
  const table = { bytes: 1, letters: new Map() };
  const code = (hex) => { table.bytes = Math.max(1, hex.length >> 1); return parseInt(hex, 16); };
  const letters = (hex) => Buffer.from(hex.slice(0, 32), 'hex').swap16().toString('utf16le');
  for (const block of cmap.slice(0, TABLE_LIMIT).split('beginbf').slice(1)) {
    const [part] = block.split('endbf');
    if (part.startsWith('char')) for (const [, from, to] of part.matchAll(/<([\da-fA-F]{2,8})>\s*<((?:[\da-fA-F]{4})+)>/g)) table.letters.set(code(from), letters(to));
    else {
      for (const [, first, last, to, list] of part.matchAll(/<([\da-fA-F]{2,8})>\s*<([\da-fA-F]{2,8})>\s*(?:<((?:[\da-fA-F]{4})+)>|\[([^[\]]*)\])/g)) {
        const each = list?.match(/[\da-fA-F]{4,}/g);
        const count = Math.min(parseInt(last, 16) - code(first) + 1, each?.length ?? 256);
        for (let i = 0; i < count; i += 1) table.letters.set(code(first) + i, each ? letters(each[i].slice(0, each[i].length & ~3)) : String.fromCharCode(parseInt(to.slice(-4), 16) + i));
      }
    }
  }
  return table;
}

function readable(bytes, table) {
  if (!table) return bytes.replaceAll('\0', '');
  let out = '';
  for (let i = 0; i + table.bytes <= bytes.length; i += table.bytes) {
    out += table.letters.get(table.bytes === 1 ? bytes.charCodeAt(i) : bytes.charCodeAt(i) * 256 + bytes.charCodeAt(i + 1)) ?? '';
  }
  return out;
}

function drawnText(content, fonts) {
  let out = '';
  let name;
  let table;
  for (const [t] of content.matchAll(/\/[^\s/<>[\]()]+|\((?:\\[\s\S]|[^\\()])*\)|<[\da-fA-F\s]*>|\bTf\b/g)) {
    if (t[0] === '/') name = t.slice(1);
    else if (t === 'Tf') table = fonts.get(name);
    else if (t[0] === '(') out += readable(literal(t), table);
    else if (t[0] === '<') out += readable(Buffer.from(t.replace(/[^\da-fA-F]/g, ''), 'hex').toString('latin1'), table);
  }
  return out;
}

async function pdfText(buf) {
  const objects = new Map(); // number -> its text, without streams
  const streams = new Map(); // number -> its unpacked stream
  let left = LIMIT;
  let from = 0;
  const addObjects = (raw) => {
    for (const piece of raw.split('endobj')) {
      const m = /\b(\d{1,7}) \d{1,5} obj/.exec(piece);
      if (m) objects.set(m[1], piece.slice(m.index + m[0].length));
    }
  };
  for (let at = buf.indexOf('stream'); at >= 0 && left > 0; at = buf.indexOf('stream', from)) {
    const end = buf.indexOf('endstream', at);
    if (end < 0) break;
    const before = buf.toString('latin1', from, at);
    const start = at + 6 + (buf[at + 6] === 13 ? 2 : 1);
    from = end + 9;
    addObjects(before);
    const dict = before.slice(before.lastIndexOf(' obj') + 1);
    if (/\/(?:Image|Length1|XRef|Metadata|Type1C|CIDFontType0C|OpenType)\b/.test(dict)) continue;
    let data = buf.subarray(start, end);
    if (dict.includes('/FlateDecode')) data = await inflate(data, { maxOutputLength: left }).catch(() => null);
    else if (dict.includes('/Filter')) continue;
    if (!data) continue;
    left -= data.length;
    const body = data.toString('latin1');
    const packed = dict.includes('/ObjStm') && /\/First (\d{1,7})/.exec(dict);
    if (packed) {
      const list = body.slice(0, packed[1]).trim().split(/\s+/).map(Number);
      for (let i = 0; i + 1 < list.length; i += 2) objects.set(String(list[i]), body.slice(Number(packed[1]) + list[i + 1], Number(packed[1]) + (list[i + 3] ?? body.length)));
    } else streams.set(/(\d{1,7}) \d{1,5} obj/.exec(before.slice(-1100).split('endobj').at(-1))?.[1] ?? `at${at}`, body);
  }
  addObjects(buf.toString('latin1', from));

  const read = new Map();
  const tables = new Map(); // font object number -> table
  for (const [number, text] of objects) {
    const at = /\/ToUnicode (\d{1,7}) /.exec(text)?.[1];
    if (!streams.has(at)) continue;
    if (!read.has(at) && read.size < 50) read.set(at, letterTable(streams.get(at)));
    if (read.has(at)) tables.set(number, read.get(at));
  }
  const fonts = new Map(); // name used on the pages -> table
  if (tables.size) for (const text of objects.values()) for (const [, name, number] of text.matchAll(/\/([^\s/<>[\]()]{1,40})\s+(\d{1,7}) \d{1,5} R/g)) if (tables.has(number)) fonts.set(name, tables.get(number));
  return [...streams.values()].filter((body) => /\bBT\b/.test(body)).map((body) => drawnText(body, fonts)).join(' ');
}

function hash32(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return h ^ (h >>> 16);
}

// Keeps up to 200 numbers made from every 15 letters in a row, never the text itself.
// Spaces are ignored because PDFs often put them inside words.
export function sketch(text) {
  const letters = text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}]/gu, '').slice(0, 30_000);
  if (letters.length < MIN_LETTERS) return [];
  const runs = new Set();
  for (let i = 0; i + RUN <= letters.length; i += 1) runs.add(hash32(letters.slice(i, i + RUN)));
  return [...runs].sort((x, y) => x - y).slice(0, SKETCH);
}

// 0 to 1: about how much of the two texts is the same.
export function likeness(a, b) {
  const [inA, inB] = [new Set(a), new Set(b)];
  const all = [...new Set([...a, ...b])].sort((x, y) => x - y).slice(0, SKETCH);
  return all.length ? all.filter((x) => inA.has(x) && inB.has(x)).length / all.length : 0;
}

export async function resumeSketch(buf, mime) {
  try {
    return sketch(mime === 'application/pdf' ? await pdfText(buf) : await docxText(buf));
  } catch {
    return []; // a damaged file is still accepted; it just cannot be compared
  }
}
