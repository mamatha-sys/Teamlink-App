export class AppError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}
export const bad = (message, field) => new AppError(400, message, field ? { field } : {});
export const forbidden = (message = 'You do not have access to this.') => new AppError(403, message);
export const notFound = (message = 'Not found.') => new AppError(404, message);
export const conflict = (message, extra) => new AppError(409, message, extra);

// What goes in the server log. A database error quotes the values that were being saved
// (names, phones, password hashes), so only its kind and the place in the code are kept.
export function forLog(err) {
  if (!String(err?.name).startsWith('PrismaClient')) return err;
  const rule = /constraint \\*"(\w+)/.exec(err.message)?.[1];
  const at = String(err.stack).split('\n').filter((l) => /^\s+at /.test(l)).join('\n');
  return [err.name, err.code, rule].filter(Boolean).join(' ') + '\n' + at;
}
