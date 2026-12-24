import fs from 'node:fs/promises';
import path from 'node:path';
import multer from 'multer';
import { config } from '../config.js';
import { change, db } from '../db.js';
import { audit } from './audit.js';
import { findVirus } from './clamd.js';
import { randomToken, sha256 } from './crypto.js';
import { bad, notFound } from './errors.js';
import { identify } from './filecheck.js';

const MAX = 5 * 1024 * 1024;
export const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX, files: 1, fields: 30, fieldSize: 20_000 } });

const DOCS = ['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'];
export const RESUME = { types: DOCS, message: 'Attach the resume as a PDF or Word (.docx) file.' };
export const PHOTO = { types: ['image/jpeg', 'image/png'], message: 'Attach a clear photo of your face as a JPG or PNG file.' };
export const SIGNED = { types: ['application/pdf'], message: 'Attach the signed agreement as a PDF.' };
export const PROOF = { types: ['application/pdf', 'image/jpeg', 'image/png'], message: 'Attach the proof as a PDF, JPG or PNG file.' };

const EXT = { 'application/pdf': 'pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx', 'image/jpeg': 'jpg', 'image/png': 'png' };

// Scans and checks the file, writes the bytes and returns the row to insert. Call before change().
// ctx says who sent it, for the audit log when a virus is found.
export async function storeFile(file, kind, userId, ctx) {
  if (!file) throw bad(kind.message, 'file');
  const originalName = [...Buffer.from(file.originalname, 'latin1').toString('utf8').replace(/[^\p{L}\p{M}\p{N}. _-]/gu, '_')].slice(-120).join('');
  const hash = sha256(file.buffer);
  const virus = await findVirus(file.buffer);
  if (virus) {
    const who = ctx ?? { user: userId ? await db.user.findUnique({ where: { id: userId } }) : null };
    await change((tx) => audit(tx, who, 'Upload refused: virus found', 'StoredFile', null, `${virus} in ${originalName}, SHA-256 ${hash}`));
    throw bad('This file has a virus, so it was not saved. Clean your device, then attach a different copy.', 'file');
  }
  const mime = identify(file.buffer);
  if (!kind.types.includes(mime)) throw bad(kind.message, 'file');
  const storedName = randomToken(24);
  await fs.mkdir(config.storageDir, { recursive: true, mode: 0o700 });
  await fs.writeFile(path.join(config.storageDir, storedName), file.buffer, { mode: 0o600 });
  return { storedName, originalName, mime, size: file.size, sha256: hash, uploadedById: userId ?? null };
}

export const discardFile = (row) => fs.rm(path.join(config.storageDir, row.storedName), { force: true });

// Always a download, never shown inside the portal's own pages. The ending comes from the
// checked type, so a file sent as "resume.exe" cannot be saved as a program.
export async function sendFile(res, row) {
  const root = path.resolve(config.storageDir);
  await fs.access(path.join(root, row.storedName)).catch(() => { throw notFound('This file is missing from storage. Tell the Super Admin.'); });
  const ext = EXT[row.mime];
  const name = new RegExp(`\\.${ext === 'jpg' ? 'jpe?g' : ext}$`, 'i').test(row.originalName) ? row.originalName : `${row.originalName}.${ext}`;
  res.attachment(name).type(row.mime);
  res.set({ 'Cache-Control': 'private, no-store', 'Content-Security-Policy': "default-src 'none'; sandbox", 'X-Content-Type-Options': 'nosniff' });
  return res.sendFile(row.storedName, { root });
}
