// Asks a verification service for the name on a PAN or bank account. Written for the
// Cashfree Secure ID API; another provider needs only this file changed.
import { config } from '../config.js';

// `reason` is one of our own words: a provider's message can repeat the PAN or account number.
const failed = (reason) => ({ status: 'FAILED', reason });
const BAD_ACCOUNT = ['INVALID_ACCOUNT_FAIL', 'ACCOUNT_BLOCKED', 'INVALID_IFSC_FAIL', 'NRE_ACCOUNT_FAIL'];

async function ask(path, body) {
  const { url, clientId, clientSecret, timeoutMs } = config.nameLookup;
  let res;
  try {
    res = await fetch(`${url}${path}`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeoutMs), body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', 'x-client-id': clientId, 'x-client-secret': clientSecret },
    });
    if (!res.ok) {
      await res.body?.cancel();
      return failed(`error ${res.status}`);
    }
    return { data: await res.json() };
  } catch (err) {
    if (err.name === 'TimeoutError') return failed('no answer in time');
    return failed(res ? 'unreadable answer' : 'could not connect');
  }
}

function found(name, reference) {
  const clean = typeof name === 'string' ? name.trim().replace(/\s+/g, ' ').slice(0, 120) : '';
  if (!clean) return failed('no name in the answer');
  if (clean.includes('*')) return failed('the name was partly hidden');
  return { status: 'FOUND', name: clean, reference };
}
const ref = (v) => (['string', 'number'].includes(typeof v) ? String(v).slice(0, 60) : null);

export async function lookupPan(pan, name) {
  // The service requires a name and accepts only these characters. Its own comparison is not used.
  const { data, ...none } = await ask('/pan', { pan, name: name.replace(/[^\p{L}\p{M}\p{N} ./&-]/gu, '') });
  if (none.status) return none;
  const reference = ref(data?.reference_id);
  if (data?.valid === false || ['INVALID', 'DELETED', 'DEACTIVATED'].includes(data?.pan_status)) return { status: 'INVALID', reference };
  return data?.valid === true ? found(data.registered_name, reference) : failed('unclear answer');
}

// Sends ₹1 to the account and returns the name the bank holds.
export async function lookupAccount(account, ifsc) {
  const { data, ...none } = await ask('/bank-account/sync', { bank_account: account, ifsc });
  if (none.status) return none;
  const reference = ref(data?.reference_id);
  if (data?.account_status === 'VALID') return found(data.name_at_bank, reference);
  return BAD_ACCOUNT.includes(data?.account_status_code) ? { status: 'INVALID', reference } : failed('unclear answer');
}
