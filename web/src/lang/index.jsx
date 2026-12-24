// Telugu and Hindi for partners and candidates. Strings are written in English in the
// code, and te.js and hi.js hold the translations, keyed by the English text.
// Staff pages stay in English. `npm run lang:check` lists what is missing.
import { cloneElement, Fragment, useEffect, useSyncExternalStore } from 'react';
import hi from './hi.js';
import te from './te.js';

export const LANGS = { en: 'English', te: 'తెలుగు', hi: 'हिन्दी' };
const WORDS = { te, hi };

let chosen = 'en';
try { chosen = localStorage.getItem('lang') ?? 'en'; } catch { /* storage is blocked: English */ }
if (!Object.hasOwn(LANGS, chosen)) chosen = 'en';

const listeners = new Set();
const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const staffPage = () => /^\/staff(\/|$)/.test(window.location.pathname);

export const lang = () => (staffPage() ? 'en' : chosen);
export const useLang = () => useSyncExternalStore(subscribe, lang);
export function setLang(code) {
  chosen = code;
  try { localStorage.setItem('lang', code); } catch { /* kept until the page is closed */ }
  listeners.forEach((fn) => fn());
}

// Values may be React elements, such as a link inside a sentence.
function fill(text, values) {
  const parts = text.split(/\{(\w+)\}/).map((part, i) => (i % 2 ? values[part] : part));
  return parts.some((p) => typeof p === 'object') ? parts.map((p, i) => <Fragment key={i}>{p}</Fragment>) : parts.join('');
}

// Server messages arrive already filled in, so "Wait 15 minutes." is matched to "Wait {n} minutes."
const patterns = Object.keys(te).filter((k) => /\{\w+\}/.test(k)).map((key) => {
  const parts = key.split(/\{(\w+)\}/);
  return { key, names: parts.filter((_, i) => i % 2), re: new RegExp(`^${parts.map((p, i) => (i % 2 ? '(.+)' : p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('')}$`) };
});

export function t(text, values) {
  if (typeof text !== 'string') return text;
  const words = WORDS[lang()];
  if (values) return fill(words?.[text] ?? text, values);
  if (!words) return text;
  if (words[text]) return words[text];
  for (const { key, names, re } of patterns) {
    const found = re.exec(text);
    if (found && words[key]) return fill(words[key], Object.fromEntries(names.map((n, i) => [n, found[i + 1]])));
  }
  return text;
}

// Around each route: draws the page again when the language changes, keeping what was typed.
function Live({ children }) {
  useLang();
  useEffect(() => { document.documentElement.lang = lang(); });
  return cloneElement(children);
}
export const translated = (routes) => routes.map((r) => ({ ...r, ...(r.element && { element: <Live>{r.element}</Live> }), ...(r.children && { children: translated(r.children) }) }));

export function LangSwitch() {
  const now = useLang();
  if (staffPage()) return null;
  return <div className="langs">{Object.entries(LANGS).map(([code, name]) => <button key={code} type="button" lang={code} aria-pressed={now === code} onClick={() => setLang(code)}>{name}</button>)}</div>;
}
