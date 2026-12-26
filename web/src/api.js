import { useCallback, useEffect, useState } from 'react';
import { lang } from './lang/index.jsx';

export async function api(path, { method = 'GET', body, form } = {}) {
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method, headers: { 'x-teamlink': '1', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: form ?? (body ? JSON.stringify(body) : undefined),
    });
  } catch {
    throw new Error('No connection. Check your internet and try again.');
  }
  const data = await res.json().catch(() => ({}));
  if (res.ok) return data;
  const err = Object.assign(new Error(data.error || 'Something went wrong. Please try again.'), data, { status: res.status });
  if (data.signedOut || data.step) window.dispatchEvent(new CustomEvent('session-changed'));
  throw err;
}
export const post = (path, body = {}) => api(path, { method: 'POST', body });
export const put = (path, body = {}) => api(path, { method: 'PUT', body });

// Sends a file with other fields.
export function postForm(path, values) {
  const form = new FormData();
  for (const [k, v] of Object.entries(values)) if (v != null && v !== '') form.append(k, v);
  return api(path, { method: 'POST', form });
}

export function useLoad(path) {
  const [state, set] = useState({ data: null, error: null });
  const reload = useCallback(async () => {
    try { set({ data: await api(path), error: null }); } catch (error) { set((s) => ({ ...s, error })); }
  }, [path]);
  useEffect(() => { reload(); }, [reload]);
  return { ...state, reload };
}

const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2 });
const whole = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
export const rupees = (paise) => ((paise ?? 0) % 100 ? inr : whole).format((paise ?? 0) / 100);
// Business dates are stored as calendar days (UTC midnight); times are shown in India time.
export const day = (v) => (v ? new Date(v).toLocaleDateString(`${lang()}-IN`, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).replace(',', '') : '');
export const when = (v) => (v ? new Date(v).toLocaleString(`${lang()}-IN`, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : '');
export const todayInput = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
