// Compares two names of one person, as different offices write them.
const TITLES = new Set(['mr', 'mrs', 'ms', 'miss', 'smt', 'shri', 'dr']);
const SHORT = { pvt: 'private', ltd: 'limited' };

function words(raw) {
  const all = String(raw || '').normalize('NFKD').replace(/\p{Script=Latin}\p{M}+/gu, (c) => c[0]).normalize('NFC').toLowerCase()
    .replace(/['’]/g, '').replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean).map((w) => SHORT[w] ?? w);
  return all.length > 1 && TITLES.has(all[0]) ? all.slice(1) : all;
}

const orders = (list) => (list.length < 2 ? [list] : list.flatMap((w, i) => orders(list.toSpliced(i, 1)).map((rest) => [w, ...rest])));
const joined = (list) => (list.length > 6 ? [[...list].sort().join('')] : orders(list).map((o) => o.join('')));

const isInitial = (w) => /^\p{L}$/u.test(w);

// The words are the same, except that some are only an initial, or an initial is left out.
// `full` counts names written in full on both sides: one is needed, or two if an initial is left out.
function sameButInitials(a, b, full = 0) {
  let [left, right] = [a, b];
  const drop = (w, i) => { left = left.toSpliced(left.indexOf(w), 1); right = right.toSpliced(i, 1); };
  let matched = full;
  for (const w of a) {
    if (w.length < 2 || !right.includes(w)) continue;
    drop(w, right.indexOf(w));
    matched += 1;
  }
  // Longer words first, so an initial is not used up by another initial.
  for (const w of [...left].sort((x, y) => y.length - x.length)) {
    const i = right.findIndex((r) => (r === w && isInitial(w)) || (r[0] === w[0] && isInitial(r) !== isInitial(w)));
    if (i >= 0) drop(w, i);
  }
  const spare = [...left, ...right];
  return matched > 0 && spare.every(isInitial) && (!spare.length || matched > 1);
}
// "Ravi Teja" written as "Raviteja": every way to join two full names.
const joinTwo = (list) => list.flatMap((x, i) => list.flatMap((y, j) => (i === j || x.length < 2 || y.length < 2 ? [] : [[x + y, ...list.filter((_, k) => k !== i && k !== j)]])));

// SAME: same words in any order, however they are spaced. CLOSE: only initials differ.
// A missing or different full name is DIFFERENT.
export function compareNames(a, b) {
  const [left, right] = [words(a), words(b)];
  if (!left.length || !right.length) return 'DIFFERENT';
  const spellings = new Set(joined(left));
  if (joined(right).some((s) => spellings.has(s))) return 'SAME';
  const hasJoined = (list, other) => list.length <= 6 && joinTwo(list).some((l) => other.includes(l[0]) && sameButInitials(l, other, 1));
  return sameButInitials(left, right) || hasJoined(left, right) || hasJoined(right, left) ? 'CLOSE' : 'DIFFERENT';
}
