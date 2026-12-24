import { PrismaClient } from '@prisma/client';

export const db = new PrismaClient();

const WRITE_LOCK = 7411;

// Every business change goes through here. The lock makes changes run one at a
// time, so "check, then write" steps cannot interleave and the audit chain never
// forks. The database constraints remain as the second line of defence.
// Keep slow work (password hashing, file storage) outside.
export function change(fn) {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${WRITE_LOCK})`;
    return fn(tx);
  }, { maxWait: 10_000, timeout: 20_000 });
}

export async function nextCode(tx, name, prefix, width = 5) {
  const [row] = await tx.$queryRaw`
    INSERT INTO "Counter" ("name", "value") VALUES (${name}, 1)
    ON CONFLICT ("name") DO UPDATE SET "value" = "Counter"."value" + 1
    RETURNING "value"`;
  return `${prefix}-${String(row.value).padStart(width, '0')}`;
}
