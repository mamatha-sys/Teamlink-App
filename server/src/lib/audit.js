import { sha256 } from './crypto.js';

const GENESIS = 'teamlink-referral';

const fingerprint = (prevHash, r) => sha256(JSON.stringify([
  prevHash, r.at.toISOString(), r.actorId, r.actorName, r.action, r.entity, r.entityId, r.detail, r.ip,
]));

// Must run inside change(), in the same transaction as the thing it records:
// if the record cannot be written, the change does not happen either.
export async function audit(tx, ctx, action, entity, entityId, detail) {
  const last = await tx.auditLog.findFirst({ orderBy: { seq: 'desc' }, select: { hash: true } });
  const prevHash = last ? last.hash : GENESIS;
  const row = {
    at: new Date(),
    actorId: ctx.user?.id ?? null,
    actorName: ctx.user?.name ?? ctx.actorName ?? 'System',
    action,
    entity,
    entityId: entityId ?? null,
    detail: detail ? String(detail).slice(0, 1000) : null,
    ip: ctx.ip ?? null,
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
