import { lookupHash, sha256 } from './crypto.js';

const GENESIS = 'teamlink-referral';

const fingerprint = (prevHash, r) => sha256(JSON.stringify([
  prevHash, r.at.toISOString(), r.actorId, r.actorName, r.action, r.entity, r.entityId, r.detail, r.ip,
]));

// The log can never be edited, so it must hold nothing an erasure would have to remove: people are
// named by their codes, and names, phones, emails, PANs and GSTINs typed into a note are left out.
const PATTERNS = [
  [/[^\s@<>(),;:]+@[^\s@<>(),;:]+\.[^\s@<>(),;:]{2,}/g, '[email]'], [/\b\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]\b/gi, '[GSTIN]'], [/\b[A-Z]{5}\d{4}[A-Z]\b/gi, '[PAN]'],
  [/(?<!ref )(?<![\w-])(?:\+?91[ -]?|0)?[6-9]\d{4}[ -]?\d{5}(?!\w)/g, '[phone]'],
];
export function hideNames(text, names = []) {
  const words = new Set(names.flatMap((n) => String(n ?? '').toLowerCase().match(/[\p{L}\p{M}\p{N}]{3,}/gu) ?? []));
  const out = String(text).replace(/[\p{L}\p{M}\p{N}]+/gu, (w) => (words.has(w.toLowerCase()) ? '[name]' : w)).replace(/\[name\](\s+\[name\])+/g, '[name]');
  return PATTERNS.reduce((s, [pattern, word]) => s.replace(pattern, word), out);
}
// Stands in for a text that is kept on its own record: shows later whether that text was changed.
export const textMark = (text) => `text ${lookupHash('note', text).slice(0, 16)}`;

const NAMES = {
  Submission: (tx, id) => tx.submission.findUnique({ where: { id }, select: { name: true } }),
  Candidate: (tx, id) => tx.candidate.findUnique({ where: { id }, select: { name: true } }),
  Application: async (tx, id) => (await tx.application.findUnique({ where: { id }, select: { candidate: { select: { name: true } } } }))?.candidate,
  OwnershipClaim: async (tx, id) => {
    const claim = await tx.ownershipClaim.findUnique({ where: { id } });
    return claim?.subjectType === 'CANDIDATE' ? NAMES.Candidate(tx, claim.subjectId) : null;
  },
  Partner: (tx, id) => tx.partner.findUnique({ where: { id }, select: { name: true } }),
  FraudCase: async (tx, id) => (await tx.fraudCase.findUnique({ where: { id }, include: { partner: true } }))?.partner,
  Dispute: async (tx, id) => {
    const d = await tx.dispute.findUnique({ where: { id }, include: { partner: true } });
    const s = d?.submissionId && await tx.submission.findUnique({ where: { id: d.submissionId } });
    return d && { name: `${d.partner.name} ${s?.name ?? ''}` };
  },
  ClientLead: async (tx, id) => ({ name: (await tx.clientLead.findUnique({ where: { id } }))?.contactName }),
  ClientInvoice: async (tx, id) => ({ name: (await tx.clientInvoice.findUnique({ where: { id }, include: { client: true } }))?.client.contactName }),
};

// Must run inside change(), in the same transaction as the thing it records:
// if the record cannot be written, the change does not happen either.
export async function audit(tx, ctx, action, entity, entityId, detail, hide = []) {
  const last = await tx.auditLog.findFirst({ orderBy: { seq: 'desc' }, select: { hash: true } });
  const prevHash = last ? last.hash : GENESIS;
  const subject = detail && entityId ? await NAMES[entity]?.(tx, entityId) : null;
  // Staff are named, because they answer for what they do. Logins of staff keep their email.
  const safe = detail && entity === 'User' && !hide.length ? String(detail) : detail && hideNames(detail, [...hide, subject?.name]);
  const { partner } = ctx.user ?? {};
  const row = {
    at: new Date(),
    actorId: ctx.user?.id ?? null,
    actorName: partner?.code ?? (ctx.user?.partnerId ? 'Partner' : ctx.user?.name) ?? ctx.actorName ?? 'System',
    action,
    entity,
    entityId: entityId ?? null,
    detail: safe ? safe.slice(0, 1000) : null,
    ip: ctx.user ? ctx.ip ?? null : null, // a candidate's address is on their consent, where it can be removed
  };
  await tx.auditLog.create({ data: { ...row, prevHash, hash: fingerprint(prevHash, row) } });
}

export async function verifyChain(db) {
  let prevHash = GENESIS;
  let after = 0;
  let checked = 0;
  for (;;) {
    const rows = await db.auditLog.findMany({ where: { seq: { gt: after } }, orderBy: { seq: 'asc' }, take: 1000 });
    if (!rows.length) return { ok: true, checked };
    for (const r of rows) {
      if (r.prevHash !== prevHash || r.hash !== fingerprint(prevHash, r)) return { ok: false, checked, brokenAt: r.seq };
      prevHash = r.hash;
      after = r.seq;
      checked += 1;
    }
  }
}
