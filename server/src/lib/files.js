import fs from 'node:fs/promises';
import path from 'node:path';
import multer from 'multer';
import { config } from '../config.js';
import { randomToken, sha256 } from './crypto.js';
import { bad } from './errors.js';

const MAX = 5 * 1024 * 1024;
export const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX, files: 1, fields: 30 } });

// The type is decided by the file's own first bytes, never by its name.
function sniff(buf) {
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (buf.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 3, 4])) && buf.includes('word/')) {
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  }
  if (buf.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]))) return 'image/png';
  return null;
}

const DOCS = ['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'];
export const RESUME = { types: DOCS, message: 'Attach the resume as a PDF or Word (.docx) file.' };
export const PHOTO = { types: ['image/jpeg', 'image/png'], message: 'Attach a clear photo of your face as a JPG or PNG file.' };
export const SIGNED = { types: ['application/pdf'], message: 'Attach the signed agreement as a PDF.' };
export const PROOF = { types: ['application/pdf', 'image/jpeg', 'image/png'], message: 'Attach the proof as a PDF, JPG or PNG file.' };

// Writes the bytes and returns the row to insert. Call before change().
export async function storeFile(file, kind, userId) {
  if (!file) throw bad(kind.message, 'file');
  const mime = sniff(file.buffer);
  if (!kind.types.includes(mime)) throw bad(kind.message, 'file');
  const storedName = randomToken(24);
  await fs.mkdir(config.storageDir, { recursive: true, mode: 0o700 });
  await fs.writeFile(path.join(config.storageDir, storedName), file.buffer, { mode: 0o600 });
  const originalName = Buffer.from(file.originalname, 'latin1').toString('utf8').replace(/[^\p{L}\p{M}\p{N}. _-]/gu, '_').slice(-120);
  return { storedName, originalName, mime, size: file.size, sha256: sha256(file.buffer), uploadedById: userId ?? null };
}

export const discardFile = (row) => fs.rm(path.join(config.storageDir, row.storedName), { force: true });

export function sendFile(res, row) {
  res.set({ 'Content-Type': row.mime, 'Cache-Control': 'private, no-store' });
  res.attachment(row.originalName);
  res.type(row.mime);
  return res.sendFile(path.resolve(config.storageDir, row.storedName));
}
