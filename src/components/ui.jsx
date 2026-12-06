import React from 'react';

const sv = (d, size = 18, sw = 2) => (p) => (
  <svg width={p.size || size} height={p.size || size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={sw} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
);
export const Icon = {
  upload: sv(<><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="17 8 12 3 7 8" /><line x1="12" x2="12" y1="3" y2="15" /></>, 20),
  plus: sv(<><path d="M5 12h14" /><path d="M12 5v14" /></>, 26, 2.4),
  camera: sv(<><path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" /><circle cx="12" cy="13" r="3" /></>, 20),
  file: sv(<><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" /><path d="M14 2v4a2 2 0 0 0 2 2h4" /></>),
  folder: sv(<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />, 14),
  search: sv(<><circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" /></>, 16),
  back: sv(<><path d="m12 19-7-7 7-7" /><path d="M19 12H5" /></>),
  chev: sv(<path d="m9 18 6-6-6-6" />, 16),
};

export const STATUS_STYLE = {
  uploaded: ['transparent', 'var(--color-accent-700)'], processing: ['transparent', 'var(--color-accent-700)'],
  completed: ['var(--color-accent-100)', 'var(--color-accent-800)'], confirmed: ['#F7C6D9', '#39323A'], verified: ['#F7C6D9', '#39323A'],
  review: ['#FFF0B3', '#39323A'], read_ok: ['#FCE7EF', '#39323A'], possible_dup: ['#FDDDE4', '#8A2440'], failed: ['#FDDDE4', '#8A2440'], duplicate: ['var(--color-neutral-200)', 'var(--color-neutral-800)'],
};
export const statusKey = (status, reason) => (status === 'review' ? (reason === 'confirm' ? 'read_ok' : reason === 'possible_dup' ? 'possible_dup' : 'review') : status);
export function StatusTag({ status, reason, t }) {
  const k = statusKey(status, reason);
  const [bg, fg] = STATUS_STYLE[k] || STATUS_STYLE[status] || STATUS_STYLE.uploaded;
  return <span className="tag" style={{ background: bg, color: fg, border: bg === 'transparent' ? '1px solid currentColor' : 0 }}>{t.st[k] || t.st[status] || status}</span>;
}
export const FolderChip = ({ folder }) => <span className="chip">{folder}</span>;

export function Seg({ options, value, onChange }) {
  return (
    <div className="seg2">
      {options.map((o) => <button key={o.v} type="button" aria-pressed={value === o.v} onClick={() => onChange(o.v)}>{o.label}</button>)}
    </div>
  );
}
export function Toggle({ on, onChange, disabled }) {
  return <button type="button" className="toggle" aria-pressed={!!on} disabled={disabled} onClick={() => onChange?.(!on)}><span /></button>;
}
export function Header({ kicker, title, left, right }) {
  return (
    <div className="hd">
      {left}
      <div style={{ flex: 1, minWidth: 0 }}><div className="kicker">{kicker}</div><h1>{title}</h1></div>
      {right}
    </div>
  );
}
export function BackBar({ label, onBack, title }) {
  return (
    <div style={{ padding: 'calc(4px + env(safe-area-inset-top)) 12px 12px', borderBottom: '2px solid var(--color-divider)' }}>
      <button className="btn btn-ghost" onClick={onBack} style={{ color: 'var(--color-text)', fontSize: 14, gap: 4 }}><Icon.back />{label}</button>
      {title && <h1 style={{ fontSize: 30, margin: '4px 8px 0' }}>{title}</h1>}
    </div>
  );
}
export function Dialog({ title, body, wawa, actions }) {
  return (
    <div className="dialog-backdrop" role="dialog" aria-modal="true">
      <div className="dialog">
        {wawa && <div style={{ display: 'flex' }}>{wawa}</div>}
        <div className="dialog-title">{title}</div>
        <div className="dialog-body">{body}</div>
        <div className="dialog-actions">{actions}</div>
      </div>
    </div>
  );
}
