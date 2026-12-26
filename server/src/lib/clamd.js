// Asks a ClamAV daemon about one file, with its INSTREAM command over TCP.
import net from 'node:net';
import { config } from '../config.js';
import { AppError } from './errors.js';

const CHUNK = 64 * 1024;
const length = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };

function ask(buffer) {
  return new Promise((resolve, reject) => {
    const { host, port, timeoutMs } = config.clamd;
    let reply = '';
    const socket = net.connect({ host, port });
    const timer = setTimeout(() => socket.destroy(new Error('no answer in time')), timeoutMs);
    socket.on('connect', () => {
      socket.write('zINSTREAM\0');
      for (let i = 0; i < buffer.length; i += CHUNK) {
        const part = buffer.subarray(i, i + CHUNK);
        socket.write(length(part.length));
        socket.write(part);
      }
      socket.write(length(0));
    });
    socket.on('data', (d) => {
      reply += d.toString('utf8');
      if (reply.includes('\0') || reply.length > 4096) { resolve(reply.split('\0')[0].trim()); socket.destroy(); }
    });
    socket.on('error', reject);
    socket.on('close', () => { clearTimeout(timer); reject(new Error('closed without an answer')); }); // no effect once answered
  });
}

// The virus name, or null for a clean file. Anything but a clear answer refuses the file.
export async function findVirus(buffer) {
  if (!config.clamd.host) return null;
  let reply;
  try {
    reply = await ask(buffer);
    if (reply === 'stream: OK') return null;
    const found = /^stream: (.+) FOUND$/.exec(reply);
    if (found) return found[1];
  } catch (err) { reply = err.message || err.code; }
  console.error('Virus scanner:', reply);
  throw new AppError(503, 'The virus check is not working right now, so your file was not saved. Please try again in a few minutes.', { field: 'file' });
}
