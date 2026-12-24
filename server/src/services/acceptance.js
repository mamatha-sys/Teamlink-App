// Proof of what a person agreed to online (section 12.4): version, time, address and exact text.
import { AppError } from '../lib/errors.js';
import { accepted } from '../legal.js';

// shown is { lang, textHash } as sent back by the page. A page left open while the wording
// changed is refused, so nobody accepts a text they did not see.
export async function recordAcceptance(tx, ctx, kind, shown = {}, about) {
  const { version, texts } = accepted[kind];
  const lang = Object.hasOwn(texts, shown.lang ?? '') ? shown.lang : 'en';
  const { body, hash } = texts[lang];
  if (shown.textHash && shown.textHash !== hash) throw new AppError(409, 'This text has changed since you opened the page. Reload it, read it again and then accept.');
  await tx.legalText.createMany({ data: { hash, kind, version, lang, body }, skipDuplicates: true });
  await tx.acceptance.create({ data: { kind, ...about, textHash: hash, version, lang, confirmed: !!shown.textHash, ip: ctx.ip, deviceId: ctx.deviceId, userAgent: ctx.userAgent, acceptedAt: new Date() } });
}

export async function findAcceptances(db, code) {
  const [partner, submission, candidate] = await Promise.all([
    db.partner.findUnique({ where: { code } }), db.submission.findUnique({ where: { code } }), db.candidate.findUnique({ where: { code }, include: { submissions: true } }),
  ]);
  const ids = submission ? [submission.id] : candidate ? candidate.submissions.map((s) => s.id) : [];
  const rows = await db.acceptance.findMany({ where: { OR: [...(partner ? [{ partnerId: partner.id }] : []), { submissionId: { in: ids } }] }, orderBy: { acceptedAt: 'desc' } });
  const texts = new Map((await db.legalText.findMany({ where: { hash: { in: rows.map((r) => r.textHash) } } })).map((t) => [t.hash, t.body]));
  const consents = await db.consentRequest.findMany({ where: { id: { in: rows.map((r) => r.consentId).filter(Boolean) } }, include: { submission: { include: { partner: true, requirement: true } } } });
  return rows.map((r) => {
    const k = consents.find((x) => x.id === r.consentId);
    return {
      id: r.id, kind: r.kind, version: r.version, lang: r.lang, textHash: r.textHash, text: texts.get(r.textHash), confirmed: r.confirmed, ip: r.ip, userAgent: r.userAgent, acceptedAt: r.acceptedAt,
      about: k ? { referral: k.submission.code, partner: k.submission.partner.code, job: k.submission.requirement.code, now: k.status } : null,
    };
  });
}
