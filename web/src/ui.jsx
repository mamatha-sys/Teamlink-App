import { createContext, useContext, useEffect, useId, useRef, useState } from 'react';
import { t } from './lang/index.jsx';

const ToastContext = createContext(() => {});
export const useToast = () => useContext(ToastContext);
export function ToastProvider({ children }) {
  const [toast, set] = useState(null); // a popover, so it shows above an open dialog
  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => set(null), 6000);
    return () => clearTimeout(timer);
  }, [toast]);
  const show = (text, bad = false) => set({ text, bad, id: Date.now() });
  return (
    <ToastContext.Provider value={show}>
      {children}
      <div aria-live="polite">{toast && <div key={toast.id} ref={(el) => el?.showPopover()} popover="manual" className={`toast ${toast.bad ? 'bad' : ''}`}>{t(toast.text)}</div>}</div>
    </ToastContext.Provider>
  );
}

const WORDS = {
  NEW: ['Received', 'plain'], SCREENING: ['Screening', 'info'], INTERVIEW: ['Interview', 'info'], SELECTED: ['Selected', 'info'], JOINED: ['Joined', 'good'], LEFT: ['Left', 'bad'],
  REJECTED: ['Rejected', 'bad'], PENDING: ['Waiting', 'warn'], ACTIVE: ['Active', 'good'], SUSPENDED: ['Suspended', 'bad'], ENDED: ['Agreement ended', 'plain'], DISABLED: ['Switched off', 'bad'], REMOVED: ['Removed', 'bad'],
  SUBMITTED: ['To review', 'warn'], ACCEPTED: ['Accepted', 'good'], OPEN: ['Open', 'warn'], CLOSED: ['Closed', 'plain'], UPHELD: ['Upheld', 'good'],
  CONFIRMED: ['Fraud confirmed', 'bad'], CLEARED: ['Cleared', 'good'], DRAFT: ['Needs approval', 'warn'], APPEALED: ['Appealed', 'warn'], SIGNED: ['Signed', 'good'], EXPIRED: ['Time over', 'plain'], REVIEW: ['Check this', 'warn'], DUPLICATE: ['Not credited', 'plain'], BLOCKED: ['Blocked', 'bad'], REFUSED: ['Candidate said no', 'bad'], CHECKED: ['Name matches', 'info'], APPROVED: ['Approved', 'good'],
  PREPARED: ['To approve', 'warn'], PAID: ['Paid', 'good'], CANCELLED: ['Cancelled', 'plain'], WAITING: ['Waiting', 'warn'], READY: ['Ready', 'good'], IN_PAYOUT: ['Being paid', 'info'],
  DEDUCT: ['To be deducted', 'bad'], VERIFIED: ['Verified', 'good'],
  GREEN: ['Low risk', 'good'], AMBER: ['Look closely', 'warn'], RED: ['High risk', 'bad'],
};
export const ROLE = { CAP: 'Client partner', FR: 'Freelance recruiter', CR: 'Candidate referrer', CORP: 'Recruitment company', SUPER_ADMIN: 'Super Admin', RECRUITER: 'Recruiter', FINANCE: 'Finance', FRAUD_REVIEWER: 'Fraud reviewer' };
export const TRUST = { NEW: 'New', VERIFIED: 'Verified', TRUSTED: 'Trusted' };
export const percent = (bp) => `${Math.round(bp) / 100}%`;
export function Badge({ value, text }) {
  const [word, tone] = WORDS[value] ?? [value, 'plain'];
  return <span className={`badge ${tone}`}>{t(text ?? word)}</span>;
}

export const Page = ({ title, action, children }) => (
  <>
    <header className="page-head"><h1>{t(title)}</h1>{action}</header>
    {children}
  </>
);
export const Section = ({ title, action, children }) => (
  <section className="section"><div className="section-head"><h2>{t(title)}</h2>{action}</div>{children}</section>
);

export function Loaded({ load, children }) {
  if (load.error && !load.data) return <div className="empty">{t(load.error.message)} <button className="link" onClick={load.reload}>{t('Try again')}</button></div>;
  if (!load.data) return <div className="empty" aria-busy="true">{t('Loading…')}</div>;
  return children(load.data);
}

// columns: [heading, row => cell, 'num'?]
export function Table({ columns, rows, empty, rowKey = (r) => r.id }) {
  if (!rows.length) return <div className="empty">{t(empty)}</div>;
  return (
    <div className="table-wrap">
      <table>
        <thead><tr>{columns.map(([h, , kind]) => <th key={h} className={kind}>{t(h)}</th>)}</tr></thead>
        <tbody>{rows.map((r) => <tr key={rowKey(r)}>{columns.map(([h, cell, kind]) => <td key={h} data-label={t(h)} className={kind}>{cell(r)}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}
export const Two = ({ top, under }) => <><div className="strong">{top}</div>{under && <div className="under">{under}</div>}</>;

export function Tabs({ items, value, onChange }) {
  return (
    <div className="tabs" role="tablist">
      {items.map(([key, label, count]) => (
        <button key={key} role="tab" aria-selected={value === key} onClick={() => onChange(key)}>{label}{count > 0 && <span className="count">{count}</span>}</button>
      ))}
    </div>
  );
}

function Field({ f, value, onChange, error }) {
  const id = useId();
  const common = { id, name: f.name, 'aria-invalid': !!error, 'aria-describedby': error || f.hint ? `${id}-h` : undefined };
  const set = (e) => onChange(e.target.value);
  if (f.type === 'checkbox') {
    return <div className="field check"><input type="checkbox" {...common} checked={!!value} onChange={(e) => onChange(e.target.checked)} /><label htmlFor={id}>{t(f.label)}</label>{error && <p id={`${id}-h`} className="error">{t(error)}</p>}</div>;
  }
  return (
    <div className={`field ${f.half ? 'half' : ''}`}>
      <label htmlFor={id}>{t(f.label)}{f.optional && <span className="optional"> {t('(optional)')}</span>}</label>
      {f.type === 'select' ? (
        <select {...common} value={value ?? ''} onChange={set}><option value="" disabled={!f.optional}>{t(f.optional ? 'None' : 'Choose')}</option>{f.options.map(([v, l]) => <option key={v} value={v}>{t(l)}</option>)}</select>
      ) : f.type === 'textarea' ? <textarea {...common} rows={3} value={value ?? ''} onChange={set} />
        : f.type === 'file' ? <input {...common} type="file" accept={f.accept} onChange={(e) => onChange(e.target.files[0])} />
          : <input {...common} type={f.type ?? 'text'} inputMode={f.inputMode} autoComplete={f.autoComplete ?? 'off'} value={value ?? ''} onChange={set} />}
      {(error || f.hint) && <p id={`${id}-h`} className={error ? 'error' : 'hint'}>{t(error || f.hint)}</p>}
    </div>
  );
}

// A form that keeps what was typed and shows the server's message beside the field.
export function Form({ fields, initial = {}, submit, onDone, label = 'Save', onCancel, danger }) {
  const [values, setValues] = useState(initial);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const shown = fields.filter((f) => !f.when || f.when(values));
  const send = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await submit(values);
      await onDone?.(result, values);
    } catch (err) { setError(err); }
    setBusy(false);
  };
  const beside = error && shown.some((f) => f.name === error.field);
  return (
    <form onSubmit={send} noValidate>
      <div className="fields">{shown.map((f) => <Field key={f.name} f={f} value={values[f.name]} onChange={(v) => setValues((s) => ({ ...s, [f.name]: v }))} error={error?.field === f.name ? error.message : null} />)}</div>
      {error && !beside && <p className="error" role="alert">{t(error.message)}</p>}
      <div className="actions">
        {onCancel && <button type="button" className="btn" onClick={onCancel}>{t('Cancel')}</button>}
        <button className={`btn ${danger ? 'danger' : 'primary'}`} disabled={busy}>{t(busy ? 'Please wait…' : label)}</button>
      </div>
    </form>
  );
}

export function Dialog({ title, onClose, children, wide }) {
  const ref = useRef(null);
  useEffect(() => { ref.current.showModal(); }, []);
  return (
    <dialog ref={ref} className={wide ? 'wide' : ''} onClose={onClose} aria-label={t(title)}>
      <div className="dialog-head"><h2>{t(title)}</h2><button className="close" aria-label={t('Close')} onClick={onClose}>×</button></div>
      {children}
    </dialog>
  );
}

// const [dialog, open] = useFormDialog(); open({ title, intro, fields, submit, label, done })
export function useFormDialog(reload) {
  const [d, set] = useState(null);
  const toast = useToast();
  const close = () => set(null);
  const node = d && (
    <Dialog key={d.title} title={d.title} onClose={close}>
      {d.intro && <div className="intro">{d.intro}</div>}
      <Form {...d} onCancel={close} fields={d.fields ?? []} onDone={async (result) => {
        close();
        await reload?.();
        if (d.after) d.after(result);
        else toast(typeof d.done === 'function' ? d.done(result) : d.done ?? 'Saved.');
      }} />
    </Dialog>
  );
  return [node, set];
}

// A button that does one thing and reports it.
export function Act({ run, done, children, className = 'btn small', reload }) {
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  return (
    <button className={className} disabled={busy} onClick={async () => {
      setBusy(true);
      try {
        const r = await run();
        await reload?.();
        if (done) toast(done);
        return r;
      } catch (err) { toast(err.message, true); } finally { setBusy(false); }
      return null;
    }}>{children}</button>
  );
}

export function Copy({ text, label = 'Copy link' }) {
  const [ok, set] = useState(false);
  return <button className="btn small" onClick={async () => { await navigator.clipboard.writeText(text); set(true); setTimeout(() => set(false), 2000); }}>{t(ok ? 'Copied' : label)}</button>;
}

export const Stat = ({ label, value, note, tone }) => <div className={`stat ${tone ?? ''}`}><span>{t(label)}</span><strong>{value}</strong>{note && <small>{t(note)}</small>}</div>;

export const Logo = () => <img className="logo" src="/logo.png" alt="TeamLink Consultants" width="640" height="148" />;

// Beside every amount a partner sees (V2, section 12.2).
export const EarningsNote = () => <p className="hint">{t('These amounts are examples based on stated salaries, not a promise of income. You earn only when the person joins, stays through the replacement period, and the client has paid TeamLink. Many partners earn nothing. There is no joining fee, and nothing is paid for bringing in other partners. Tax is deducted as the law requires.')}</p>;
