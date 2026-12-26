// Sends one SMS through any provider that takes an HTTP POST. The address, sign-in header
// and body come from the environment, so changing provider needs no code.
import { config } from '../config.js';

export const smsOn = () => !!(config.sms.url || config.sms.log);

// to: ten digits. kind: CODE or LINK, for the template ID Indian operators ask for (DLT).
export async function sendSms({ to, text, kind }) {
  const { url, authHeader, body, form, templates, timeoutMs } = config.sms;
  if (!url) {
    if (config.sms.log && !config.production) return console.log(`[SMS to ${to}] ${text}`);
    throw new Error('No SMS provider is set.');
  }
  const values = { to: `91${to}`, phone: to, text, template: templates[kind] };
  const filled = Object.fromEntries(Object.entries(body).map(([k, v]) => [k, typeof v === 'string' ? v.replace(/\{(\w+)\}/g, (all, name) => values[name] ?? all) : v]));
  const at = authHeader.indexOf(':');
  const res = await fetch(url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
    headers: { 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json', ...(at > 0 ? { [authHeader.slice(0, at).trim()]: authHeader.slice(at + 1).trim() } : {}) },
    body: form ? new URLSearchParams(filled).toString() : JSON.stringify(filled),
  });
  await res.body?.cancel();
  // Only the status: a provider's answer can repeat the message, and the code in it.
  if (!res.ok) throw new Error(`The SMS provider answered ${res.status}.`);
  return undefined;
}
