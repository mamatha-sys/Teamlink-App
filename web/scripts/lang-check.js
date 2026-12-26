// Lists what a partner or candidate can see that has no Telugu or Hindi yet.
// It reads the code, so it can name a string that is never shown. Staff pages are skipped.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSync } from 'vite';
import hi from '../src/lang/hi.js';
import te from '../src/lang/te.js';

const web = fileURLToPath(new URL('../src/', import.meta.url));
const server = fileURLToPath(new URL('../../server/src/', import.meta.url));
// Shown to staff only, or not words at all.
const SKIP = new Set(['Staff sign in', 'Fraud confirmed', 'Cleared', 'Needs approval', 'Check this', 'Name matches', 'To approve', 'Low risk', 'Look closely', 'High risk', 'Super Admin', 'Recruiter', 'Finance', 'Fraud reviewer',
  'TeamLink Consultants', 'cybercrime.gov.in', 'Content-Type', 'Asia/Kolkata', 'btn small', 'Your role does not include this action.', '{label} is above the ₹2 crore limit.', '{label} cannot be above {max}%.', '{label} is too high.', 'Missing', 'A {value} payout cannot be taken out.', 'Choose {label}.',
  "Only this month's check can be changed. It covers everything since the last one."]);
const SKIP_CODE = ['NOTICE', 'Account', 'ICONS']; // ICONS are drawings; the consent notice holds its own three languages; Account is the staff page
const nodes = (v) => (Array.isArray(v) ? v : v && typeof v === 'object' ? Object.entries(v).filter(([k]) => k !== 'parent').map(([, x]) => x) : []).filter((x) => x && typeof x === 'object');
const read = (file) => { const text = fs.readFileSync(file, 'utf8'); return { file, text, body: parseSync(file, text).program.body }; };
const names = (n, out = new Set()) => { if (['Identifier', 'JSXIdentifier'].includes(n.type)) out.add(n.name); nodes(n).forEach((x) => names(x, out)); return out; };
const nameOf = (n) => n?.name ?? n?.value ?? n?.property?.name;

const missing = new Map(); // text => [languages, first place]
const raw = [];
const place = (src, node) => `${path.relative(path.join(web, '../..'), src.file)}:${src.text.slice(0, node.start).split('\n').length}`;
function want(src, node, text) {
  if (SKIP.has(text) || /^[A-Z]+$/.test(text)) return; // PAN, GSTIN, TDS are the same everywhere
  const langs = [['te', te], ['hi', hi]].filter(([, words]) => !words[text]).map(([l]) => l);
  if (langs.length && !missing.has(text)) missing.set(text, [langs.join(', '), place(src, node)]);
}
const template = (n) => n.quasis.map((q, i) => q.value.cooked + (i < n.expressions.length ? `{${nameOf(n.expressions[i]) ?? 'value'}}` : '')).join('');
// A template with values matches any key with the same words around the values.
const shape = (s) => s.replace(/\{\w+\}/g, '{}');
const shapes = [te, hi].map((words) => new Set(Object.keys(words).map(shape)));
const wantShape = (src, n, text) => { if (!shapes.every((s) => s.has(shape(text)))) want(src, n, text); };

// ---- web pages ----
const NOT_WORDS = ['className', 'to', 'path', 'href', 'src', 'type', 'name', 'accept', 'autoComplete', 'inputMode', 'key', 'method', 'lang', 'popover', 'tone', 'style', 'role', 'target'];
const CODE_CALLS = ['post', 'put', 'api', 'postForm', 'useLoad', 'includes', 'split', 'join', 'addEventListener', 'removeEventListener', 'createElement', 'CustomEvent', 'NumberFormat', 'toLocaleDateString', 'toLocaleString'];
const looksLikeWords = (s) => /^[A-Z(][a-z]/.test(s) || /[a-z…] ?[a-z]/i.test(s) && /\s/.test(s.trim());

function scanWeb(found) {
  let src;
  const visit = (n) => {
    if (n.type === 'ImportDeclaration') return;
    if (n.type === 'CallExpression' || n.type === 'NewExpression') {
      const fn = nameOf(n.callee);
      if (CODE_CALLS.includes(fn)) return void [n.callee, ...n.arguments.filter((a) => !['Literal', 'TemplateLiteral'].includes(a.type))].forEach(visit);
      if (fn === 't') {
        const [a, values] = n.arguments;
        if (a.type === 'TemplateLiteral') raw.push([place(src, a), template(a)]);
        for (const x of [a, a.consequent, a.alternate]) if (x?.type === 'Literal') want(src, x, x.value);
        if (values) visit(values);
      }
    }
    if ((n.type === 'JSXAttribute' || n.type === 'Property') && NOT_WORDS.includes(nameOf(n.key ?? n.name))) {
      const v = n.value?.expression ?? n.value;
      if (['Literal', 'TemplateLiteral', 'ConditionalExpression'].includes(v?.type)) return;
    }
    if (n.type === 'BinaryExpression') return;
    if (n.type === 'JSXText' && /\p{L}{2}/u.test(n.value) && !SKIP.has(n.value.trim())) raw.push([place(src, n), n.value.trim()]);
    if (n.type === 'Literal' && typeof n.value === 'string' && /^[\x20-\x7e…“”’–₹]*$/.test(n.value) && (looksLikeWords(n.value) || te[n.value] || hi[n.value])) want(src, n, n.value);
    if (n.type === 'TemplateLiteral' && looksLikeWords(template({ quasis: n.quasis, expressions: [] }))) wantShape(src, n, template(n));
    if (n.type === 'JSXExpressionContainer' && n.expression.type === 'MemberExpression' && nameOf(n.expression) === 'message') raw.push([place(src, n), src.text.slice(n.start, n.end)]);
    nodes(n).forEach(visit);
  };
  for (src of found) visit(src.node);
}

// The pages in main.jsx that are not under /staff, and every component and function those use.
// Partner and staff screens can share a file, so this goes by name and not by file.
const main = read(path.join(web, 'main.jsx'));
const used = new Set();
(function routes(n) {
  if (n.type === 'ImportDeclaration') return;
  if (n.type === 'ObjectExpression' && n.properties.some((p) => nameOf(p.key) === 'path' && String(p.value.value).startsWith('/staff'))) return;
  if (['JSXIdentifier', 'Identifier'].includes(n.type)) used.add(n.name);
  nodes(n).forEach(routes);
}(main.body));
const parts = fs.readdirSync(web).filter((f) => /\.jsx?$/.test(f) && f !== 'main.jsx').flatMap((f) => tops(read(path.join(web, f))));
const imports = (file) => read(file).body.filter((n) => n.type === 'ImportDeclaration' && n.source.value.startsWith('.')).map((n) => path.resolve(path.dirname(file), n.source.value));
const from = new Map([main.file, ...new Set(parts.map((d) => d.file))].map((file) => [file, imports(file)]));
const shown = new Set();
function show(file, wanted) {
  for (const name of wanted) {
    if (SKIP_CODE.includes(name)) continue;
    const same = parts.filter((d) => d.name === name && d.file === file);
    for (const d of same.length ? same : parts.filter((p) => p.name === name && from.get(file).includes(p.file))) if (!shown.has(d)) { shown.add(d); show(d.file, names(d.node)); }
  }
}
show(main.file, used);
scanWeb([...tops(main), ...shown]);

// ---- server messages: the partner and public routes, and the functions they reach ----
const list = (dir) => fs.readdirSync(path.join(server, dir)).filter((f) => f.endsWith('.js')).map((f) => read(path.join(server, dir, f)));
const START = { text: 'Enter', money: 'Enter', count: 'Enter', percent: 'Enter', day: 'Pick' };
function scanServer(src, top) {
  if (src.node.init?.type === 'Literal' && /^[A-Z][a-z].* .*\.$/.test(src.node.init.value)) want(src, src.node, src.node.init.value); // const WRONG = 'Wrong email or password.'
  (function visit(n) {
    if (n.type === 'CallExpression' || n.type === 'NewExpression') {
      const fn = nameOf(n.callee);
      const at = fn === 'AppError' ? 1 : 0;
      const first = n.arguments[at];
      const message = ['bad', 'conflict', 'notFound', 'forbidden', 'refuse', 'yes', 'AppError'].includes(fn);
      for (const a of first?.type === 'ConditionalExpression' ? [first.consequent, first.alternate] : [first]) {
        if (message && a?.type === 'Literal' && a.value) want(src, a, a.value);
        if (message && a?.type === 'TemplateLiteral') wantShape(src, a, template(a));
        if (Object.hasOwn(START, fn) && n.callee.type === 'Identifier' && a?.type === 'Literal') want(src, a, `${START[fn]} ${a.value}${START[fn] === 'Enter' && ['money'].includes(fn) ? ' in rupees' : ''}.`);
      }
      if (['min', 'max', 'regex', 'refine', 'int', 'positive'].includes(fn)) for (const a of n.arguments.slice(1)) { if (a.type === 'Literal') want(src, a, a.value); else if (a.type === 'TemplateLiteral' && !/^Enter|^Pick/.test(template(a))) wantShape(src, a, template(a)); }
      if (fn === 'notify') { const a = n.arguments.at(-1); if (a.type === 'TemplateLiteral') wantShape(src, a, template(a)); else if (a.type === 'Literal') want(src, a, a.value); }
    }
    if (n.type === 'AssignmentPattern' && nameOf(n.left) === 'message' && n.right.type === 'Literal') want(src, n.right, n.right.value);
    if (n.type === 'Property' && ['error', 'message', 'status'].includes(nameOf(n.key))) (function words(v) {
      if (v.type === 'Literal' && /^[A-Z][a-z]/.test(v.value)) want(src, v, v.value);
      else if (v.type === 'TemplateLiteral' && !/^Enter|^Pick/.test(template(v))) wantShape(src, v, template(v));
      else if (v.type !== 'BinaryExpression') nodes(v).forEach(words);
    }(n.value));
    if (n.type === 'Property' && n.value.type === 'Literal' && ['STATUS', 'PENDING'].includes(top)) want(src, n.value, n.value.value);
    nodes(n).forEach(visit);
  }(src.node));
}
// Every named thing at the top of a file.
function tops(src) { return src.body.flatMap((n) => { const d = n.declaration ?? n; return d.type === 'VariableDeclaration' ? d.declarations.map((x) => ({ ...src, node: x, name: nameOf(x.id) })) : [{ ...src, node: d, name: nameOf(d.id) }]; }); }
const ofRouter = (d) => d.node.type === 'ExpressionStatement' && nameOf(d.node.expression.callee?.object);
const allRoutes = list('routes').flatMap(tops);
const staffRouters = new Set([...read(path.join(server, 'app.js')).text.matchAll(/api\.use\('\/staff[^']*', (.*)\);/g)].flatMap((m) => m[1].split(', ')));
const isStaff = (d) => staffRouters.has(ofRouter(d));
const routeCode = new Map(allRoutes.filter((d) => d.name && !ofRouter(d)).map((d) => [d.name, d]));
const routes = allRoutes.filter((d) => ofRouter(d) && !isStaff(d));
const library = new Map([...routeCode.values(), ...list('services'), ...list('lib').filter((s) => !s.file.endsWith('validate.js'))].flatMap((d) => (d.node ? [d] : tops(d))).filter((d) => d.name).map((d) => [d.name, d]));
const reached = new Set();
const queue = routes.flatMap((r) => [...names(r.node)]);
while (queue.length) {
  const d = library.get(queue.pop());
  if (d && !reached.has(d)) { reached.add(d); queue.push(...names(d.node)); }
}
const notices = [...allRoutes, ...list('services').flatMap(tops)]; // staff actions write notices to partners
for (const s of [...routes, ...reached, ...list('middleware').flatMap(tops), ...tops(read(path.join(server, 'lib/validate.js'))), ...tops(read(path.join(server, 'app.js')))]) scanServer(s, s.name);
for (const s of notices) (function visit(n) { if (n.type === 'CallExpression' && nameOf(n.callee) === 'notify') scanServer({ ...s, node: n }); nodes(n).forEach(visit); }(s.node));

// ---- report ----
for (const key of new Set([...Object.keys(te), ...Object.keys(hi)])) {
  const slots = (s) => [...(s ?? '').matchAll(/\{\w+\}/g)].map((m) => m[0]).sort().join();
  for (const [l, words] of [['te', te], ['hi', hi]]) {
    if (!words[key]) { if (!missing.has(key)) missing.set(key, [l, 'the other language has it']); } else if (slots(words[key]) !== slots(key) && !key.endsWith('is too long.')) raw.push([`${l}.js`, `{values} differ: ${key}`]);
  }
}
for (const [text, [langs, where]] of missing) console.log(`${langs}\t${JSON.stringify(text)}\t${where}`);
if (raw.length) console.log(`\nNot passed through t('...', { value }):\n${raw.map(([where, text]) => `${where}\t${text}`).join('\n')}`);
console.log(`\n${missing.size} without a translation, ${raw.length} not passed through t().`);
process.exitCode = missing.size || raw.length ? 1 : 0;
