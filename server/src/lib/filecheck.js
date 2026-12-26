// Decides what a file is from its own bytes, never its name, and refuses files that can
// run something when opened. This is a first line of defence beside the virus scanner.
import zlib from 'node:zlib';
import { bad } from './errors.js';

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const MB = 1024 * 1024;
const SIDE = 20_000; // pixels; a small file can claim a huge picture and freeze the viewer

const LOCKED = 'This PDF is locked, so it cannot be checked. Open it, choose Print, then Save as PDF, and attach the new file.';
const ACTIVE_PDF = 'This PDF has scripts, a form program or files inside it. Open it, choose Print, then Save as PDF, and attach the new file.';
const UNCLEAR_PDF = 'This PDF could not be checked. Open it, choose Print, then Save as PDF, and attach the new file.';
const ACTIVE_WORD = 'This Word file has macros or linked programs inside it. Save it as a PDF and attach that.';

// ---- PDF -----------------------------------------------------------------------------
const ACTIVE = ['JavaScript', 'Launch', 'EmbeddedFile', 'EmbeddedFiles', 'RichMedia', 'XFA', 'ImportData', 'SubmitForm', 'GoToE'];
const OBJECT = /\d\s+\d+\s+obj\b/;

const indexOr = (s, what, from) => {
  const i = typeof what === 'string' ? s.indexOf(what, from) : s.search(what);
  return i < 0 ? s.length : i;
};

// Where the text in brackets that starts at i ends, or -1 if it runs into the next object.
function endOfText(s, i) {
  let depth = 0;
  for (let k = i; k < s.length; k += 1) {
    const c = s[k];
    if (c === '\\') k += 1;
    else if (c === '(') depth += 1;
    else if (c === ')') { depth -= 1; if (!depth) return k + 1; }
    else if (c === 'e' && s.startsWith('endobj', k)) return -1;
  }
  return -1;
}

// Collects the PDF names used outside texts and stream data, so that "JavaScript" in a
// title or a link is fine. Hidden objects (compressed ones, or ones inside a stream) are read too.
function pdfNames(s, all, room) {
  const token = /\/([^\x00-\x20()<>[\]{}/%]*)|\(|\bstream\b\s*/g;
  let own = new Set(); // since the last stream
  let plainUntil = 0; // brackets before this did not close
  let end = -1; // the next "endstream" and the next object, kept so a hostile file is not searched over and over
  let object = -1;
  for (let m = token.exec(s); m; m = token.exec(s)) {
    if (m[1] !== undefined) {
      const name = m[1].replace(/#([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
      own.add(name);
      all.add(name);
    } else if (m[0] === '(') {
      if (m.index < plainUntil) continue;
      const close = endOfText(s, m.index);
      if (close > 0) { token.lastIndex = close; continue; }
      plainUntil = indexOr(s, 'endobj', m.index);
    } else {
      const from = token.lastIndex;
      if (end < from) end = indexOr(s, 'endstream', from);
      if (object < from) object = from + indexOr(s.slice(from), OBJECT);
      const skip = object > end; // real stream data has no objects in it
      if (own.has('ObjStm')) {
        if (own.has('Filter')) {
          if (!skip || room.unclear || !own.has('FlateDecode') || own.has('Predictor')) room.unclear = true;
          else {
            try {
              const out = zlib.inflateSync(Buffer.from(s.slice(from, end), 'latin1'), { maxOutputLength: Math.max(1, room.left), finishFlush: zlib.constants.Z_SYNC_FLUSH });
              room.left -= out.length;
              pdfNames(out.toString('latin1'), all, room);
            } catch { room.unclear = true; }
          }
        }
        // Not compressed: the loop reads it as it goes on.
        else { own = new Set(); continue; }
      }
      own = new Set();
      if (skip) token.lastIndex = end;
    }
  }
}

function checkPdf(buf) {
  const s = buf.toString('latin1');
  if (!s.includes('%%EOF')) return null; // cut short, or only pretending
  const names = new Set();
  const room = { left: 30 * MB, unclear: false };
  pdfNames(s, names, room);
  if (names.has('Encrypt')) throw bad(LOCKED, 'file');
  if (ACTIVE.some((n) => names.has(n))) throw bad(ACTIVE_PDF, 'file');
  if (room.unclear) throw bad(UNCLEAR_PDF, 'file');
  return 'application/pdf';
}

// ---- Word -----------------------------------------------------------------------------
// The list of files in a zip, from the directory at its end, which is what Word reads.
function zipEntries(buf) {
  const end = buf.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  if (end < 0) return null;
  const list = [];
  let at = buf.readUInt32LE(end + 16);
  for (let left = buf.readUInt16LE(end + 10); left > 0; left -= 1) {
    if (buf.readUInt32LE(at) !== 0x02014b50) return null;
    const nameEnd = at + 46 + buf.readUInt16LE(at + 28);
    list.push({
      name: buf.toString('utf8', at + 46, nameEnd).replaceAll('\\', '/').toLowerCase(), locked: buf.readUInt16LE(at + 8) & 1, packed: buf.readUInt16LE(at + 10) !== 0,
      stored: buf.readUInt32LE(at + 20), size: buf.readUInt32LE(at + 24), start: buf.readUInt32LE(at + 42),
    });
    at = nameEnd + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
  return list;
}
function readEntry(buf, e) {
  const from = e.start + 30 + buf.readUInt16LE(e.start + 26) + buf.readUInt16LE(e.start + 28);
  const data = buf.subarray(from, from + e.stored);
  return (e.packed ? zlib.inflateRawSync(data, { maxOutputLength: 5 * MB }) : data).toString('utf8').replaceAll('\0', '');
}

// Word loads linked templates and objects by itself. A template on the writer's own disk is normal.
const loadsFromOutside = (rels) => (rels.match(/<[^<>]*\bRelationship\b[^<>]*>/g) ?? []).some((r) => {
  const get = (name) => new RegExp(`\\b${name}\\s*=\\s*(["'])(.*?)\\1`, 's').exec(r)?.[2] ?? '';
  if (!/^external$/i.test(get('TargetMode')) || !/(attachedTemplate|oleObject|frame|subDocument)$/i.test(get('Type'))) return false;
  const target = get('Target').trim();
  return !(/^(file:\/\/(localhost)?\/)?[a-z]:/i.test(target) || /^file:\/\/(localhost)?\/[^/\\&%]/i.test(target) || !/[:&]|^[\\/]{2}/.test(target));
});

function checkWord(buf) {
  const list = zipEntries(buf);
  const types = list?.find((e) => e.name === '[content_types].xml');
  if (!types || !list.some((e) => /^word\/document\d*\.xml$/.test(e.name))) return null;
  if (list.some((e) => e.locked) || list.reduce((n, e) => n + e.size, 0) > 200 * MB) return null;
  const active = list.some((e) => /vbaproject|\/activex\/|\/embeddings\/.*\.bin$/.test(e.name)) || /macroEnabled|vbaProject/i.test(readEntry(buf, types))
    || list.some((e) => /^word\/_rels\/.*\.rels$/.test(e.name) && loadsFromOutside(readEntry(buf, e)));
  if (active) throw bad(ACTIVE_WORD, 'file');
  return DOCX;
}

// ---- pictures ---------------------------------------------------------------------------
const fits = (width, height) => width > 0 && height > 0 && width <= SIDE && height <= SIDE;

function checkJpeg(buf) {
  for (let i = 2; i + 9 <= buf.length;) {
    if (buf[i] !== 0xff) return null;
    const marker = buf[i + 1];
    if (marker === 0xff) { i += 1; continue; }
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return fits(buf.readUInt16BE(i + 7), buf.readUInt16BE(i + 5)) ? 'image/jpeg' : null;
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return null;
}
const checkPng = (buf) => (buf.toString('latin1', 12, 16) === 'IHDR' && fits(buf.readUInt32BE(16), buf.readUInt32BE(20)) ? 'image/png' : null);

const STARTS = [['%PDF-', checkPdf], ['PK\x03\x04', checkWord], ['\xff\xd8\xff', checkJpeg], ['\x89PNG\r\n\x1a\n', checkPng]];

// The type, or null when it is none of ours or is damaged. Throws when the file is unsafe.
export function identify(buf) {
  const check = STARTS.find(([start]) => buf.toString('latin1', 0, start.length) === start)?.[1];
  try {
    return check ? check(buf) : null;
  } catch (err) {
    if (err instanceof RangeError || err.code?.startsWith('Z_') || err.code?.startsWith('ERR_')) return null; // damaged
    throw err;
  }
}
