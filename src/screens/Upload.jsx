import React, { useEffect, useRef, useState } from 'react';
import Wawa from '../components/Wawa';
import { Icon, Dialog, Header } from '../components/ui';
import { processFile, fileKind, vendorHistory } from '../lib/api';
import { fill, FOLDERS, CAT_NAMES } from '../lib/format';
import { errorKey } from '../lib/aiSuggest';

let seq = 0;
const STEP = { queued: 0, reading: 1 };
const ERR = ['failed', 'bad', 'big', 'empty'];
// The user's choice to let Mireld AI read receipt pages. Stored on this device only.
const CONSENT_KEY = 'wawa.aiImageConsent.v1';
// Why AI was not used, shown on the job card. Codes not listed here use the shared AI error text.
const FALLBACK_KEY = { TOO_MANY_PAGES: 'aiFbPages', TOO_LARGE: 'aiFbLarge', RENDER_FAILED: 'aiFbRender', PDF_UNREADABLE: 'aiFbRender', UNSUPPORTED_TYPE: 'aiFbRender', AI_NO_RECEIPT: 'aiFbNone' };

export default function Upload({ app }) {
  const { t, settings, categories, receipts } = app;
  // On by default (Mireld is the primary reader). Off only when the user has switched it off on this device.
  const [aiOn, setAiOn] = useState(() => { try { return localStorage.getItem(CONSENT_KEY) !== 'no'; } catch { return true; } });
  const toggleAi = (on) => { setAiOn(on); try { localStorage.setItem(CONSENT_KEY, on ? 'yes' : 'no'); } catch { /* storage blocked: keep the choice for this visit only */ } };
  const [creditPopup, setCreditPopup] = useState(false);
  const fallbackText = (code) => t[FALLBACK_KEY[code]] || t['aiErr_' + errorKey(code)] || t.aiErr_OTHER;
  const catNames = CAT_NAMES;
  const limitMb = Number(settings.upload_limit_mb || 20);
  const [folder, setFolder] = useState(null);
  const [staged, setStaged] = useState([]);
  const [capture, setCapture] = useState(null);
  const [jobs, setJobs] = useState([]);
  const [askFolder, setAskFolder] = useState(false);
  const [, tick] = useState(0);
  const batchStart = useRef(0);
  const camRef = useRef(null);
  const fileRef = useRef(null);
  const active = jobs.filter((j) => !j.done);

  useEffect(() => { if (!active.length) return; const i = setInterval(() => tick((x) => x + 1), 1000); return () => clearInterval(i); }, [active.length]);

  const toStaged = (file) => ({ key: ++seq, file, name: file.name || 'Camera.jpg', ext: (fileKind(file)?.ext || file.name.split('.').pop() || '').toUpperCase(), size: (file.size / 1048576).toFixed(1) + ' MB', img: file.type.startsWith('image/') ? URL.createObjectURL(file) : null, rot: null });
  const onFiles = (e) => { const list = Array.from(e.target.files || []).map(toStaged); setStaged((s) => [...s, ...list]); e.target.value = ''; };
  const onCamera = (e) => { const f = e.target.files?.[0]; if (f) setCapture(toStaged(f)); e.target.value = ''; };
  const upd = (key, patch) => setJobs((js) => js.map((j) => (j.key === key ? { ...j, ...patch } : j)));

  async function runOne(key, file, dest, opts = {}) {
    upd(key, { stage: 'reading', done: false, prog: null });
    try {
      const res = await processFile(file, dest, limitMb, catNames, vendorHistory(receipts), { ...opts, onProgress: (p) => upd(key, { prog: p }) });
      const keep = res.failedPages?.length ? file : null; // keep the file in memory only while a retry is possible
      upd(key, { done: true, stage: res.outcome, res, file: keep, dest, dupId: res.existing?.id, dupNo: res.existing?.receipt_no, dupDeleted: !!res.existing?.deleted, error: res.error });
      if (res.aiFallback === 'CREDITS_EXHAUSTED') setCreditPopup(true);
      if (res.saved?.length) app.notify(fill(t.upFound, { n: res.saved.length }), res.saved.every((x) => x.reason === 'confirm') ? 'happy' : 'confused');
    } catch (e) {
      upd(key, { done: true, stage: 'failed', error: e.message || String(e), file, dest });
    }
    app.refresh();
  }
  async function run(dest) {
    setAskFolder(false);
    const items = staged; setStaged([]);
    if (!active.length) batchStart.current = Date.now();
    setJobs((js) => [...items.map((s) => ({ key: s.key, name: s.name, ext: s.ext, stage: 'queued', done: false })), ...js]);
    for (const s of items) {
      if (s.img) URL.revokeObjectURL(s.img);
      await runOne(s.key, s.file, dest, { rotation: s.rot, aiImages: aiOn });
    }
  }
  const retryJob = (j, rot) => runOne(j.key, j.file, j.dest, { force: true, onlyPages: j.res?.failedPages?.length && !rot ? j.res.failedPages : null, rotation: rot ?? null });
  const forget = (j) => setJobs((js) => js.filter((x) => x.key !== j.key));
  const submit = () => (folder ? run(folder) : setAskFolder(true));

  const fails = jobs.filter((j) => j.done && ERR.includes(j.stage)).length;
  const found = jobs.reduce((a, j) => a + (j.res?.saved?.length || 0), 0);
  const checks = jobs.reduce((a, j) => a + (j.res?.saved?.filter((x) => x.reason !== 'confirm').length || 0), 0);
  const reads = found;
  let mood = 'neutral', msg = t.upIdle;
  if (active.length) { mood = active.length >= 3 && Date.now() - batchStart.current > 2200 ? 'tired' : 'neutral'; msg = mood === 'tired' ? t.upTired : fill(t.upBusy, { n: active.length }); }
  else if (staged.length && !folder) { mood = 'confused'; msg = t.upNoFolder; }
  else if (staged.length) msg = t.upReady;
  else if (jobs.length) { if (fails) { mood = 'stressed'; msg = fill(t.upFail, { n: fails }); } else if (checks) { mood = 'confused'; msg = fill(t.upCheck, { n: checks }); } else { mood = 'happy'; msg = fill(t.upDone, { n: reads }); } }
  else if (!folder) { mood = 'confused'; msg = t.upNoFolder; }
  const tone = mood === 'confused' ? ' yellow' : mood === 'stressed' ? ' rose' : '';

  return (
    <>
      <input ref={camRef} type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={onCamera} />
      <input ref={fileRef} type="file" multiple accept=".pdf,application/pdf,.jpg,.jpeg,.png,image/jpeg,image/png" style={{ display: 'none' }} onChange={onFiles} />
      <Header kicker={t.intake} title={t.uploadReceipt} />
      <div className={'speech' + tone} style={{ borderBottomWidth: 1 }}><Wawa mood={mood} size={64} pulse={app.celebrate} /><p style={{ flex: 1 }}>{msg}</p></div>
      <div className="pad" style={{ paddingBottom: 0 }}>
        <p style={{ fontSize: 14, margin: '0 0 14px' }}>{t.uploadIntro}</p>
        <div className="label" style={{ marginBottom: 6 }}>{t.step0}</div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', border: '2px solid ' + (folder ? 'var(--rose)' : 'var(--color-divider)') }}>
          {FOLDERS.map((f, i) => (
            <button key={f} onClick={() => setFolder(folder === f ? null : f)} aria-pressed={folder === f}
              style={{ border: 0, borderRight: i ? 0 : '2px solid var(--color-divider)', padding: 14, textAlign: 'left', cursor: 'pointer', background: folder === f ? 'var(--color-accent)' : 'transparent', color: 'var(--color-text)', minHeight: 64 }}>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}><Icon.folder /><span style={{ fontSize: 16, fontWeight: 800, letterSpacing: '.04em' }}>{f}</span></div>
              <div style={{ fontSize: 11, opacity: 0.85, marginTop: 2 }}>{i ? t.folderSubF : t.folderSubA}</div>
            </button>
          ))}
        </div>
        {!folder && <div className="muted" style={{ marginTop: 6 }}>{t.folderHint}</div>}
      </div>
      <div className="pad">
        <div className="label" style={{ marginBottom: 6 }}>{t.stepAdd}</div>
        <button className="btn btn-primary btn-wide" onClick={() => fileRef.current?.click()}><Icon.file />{t.choosePdf}</button>
        <button className="btn btn-secondary btn-wide" style={{ marginTop: 8, padding: '14px 16px' }} onClick={() => camRef.current?.click()}><Icon.camera />{t.camera}</button>
        <div className="muted" style={{ marginTop: 8 }}>{fill(t.fileRules, { mb: limitMb })}</div>
        <div style={{ marginTop: 10, padding: '8px 10px', background: 'var(--butter)', fontSize: 12 }}>{t.privacyNote}</div>
        <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', marginTop: 10, padding: '10px', border: '2px solid var(--color-divider)', cursor: 'pointer' }}>
          <input type="checkbox" checked={aiOn} onChange={(e) => toggleAi(e.target.checked)} style={{ marginTop: 3, width: 18, height: 18 }} />
          <span style={{ fontSize: 13 }}>
            <b style={{ display: 'block' }}>{t.aiConsentTitle}</b>
            {aiOn ? t.aiConsentOn : t.aiConsentOff}
            <span className="muted" style={{ display: 'block', marginTop: 4 }}>{t.aiConsentBody}</span>
          </span>
        </label>
      </div>
      {staged.length > 0 && (
        <>
          <div style={{ borderTop: '2px solid var(--color-divider)', padding: '14px 20px 6px', display: 'flex', alignItems: 'baseline', gap: 8 }}><h6 style={{ margin: 0, flex: 1 }}>{fill(t.stagedTitle, { n: staged.length })}</h6><span className="chip">{folder || '—'}</span></div>
          {staged.map((f) => (
            <div key={f.key} style={{ display: 'flex', gap: 12, alignItems: 'center', padding: '10px 20px', borderTop: '1px solid var(--color-divider)' }}>
              <div className="thumb" style={{ backgroundImage: f.img ? `url(${f.img})` : 'none', backgroundPosition: 'center', transform: `rotate(${f.rot || 0}deg)`, transition: 'transform .2s' }}>{f.img ? '' : f.ext}</div>
              <div style={{ flex: 1, minWidth: 0 }}><div className="ell" style={{ fontSize: 13, fontWeight: 600 }}>{f.name}</div><div className="muted">{f.size} · {f.ext} · {f.rot === null ? t.rotAuto : f.rot + '°'}</div></div>
              <button className="btn btn-ghost" style={{ fontSize: 13, color: 'var(--color-text)' }} onClick={() => setStaged((st) => st.map((x) => (x.key === f.key ? { ...x, rot: ((x.rot || 0) + 90) % 360 } : x)))}>↻ {t.rotate}</button>
              <button className="btn btn-ghost" style={{ fontSize: 13, color: 'var(--color-text)' }} onClick={() => { if (f.img) URL.revokeObjectURL(f.img); setStaged((s) => s.filter((x) => x.key !== f.key)); }}>{t.remove}</button>
            </div>
          ))}
          <div style={{ padding: '12px 20px 16px', borderTop: '1px solid var(--color-divider)' }}><button className="btn btn-primary btn-wide" onClick={submit}>{folder ? fill(t.submitTo, { f: folder }) : t.submitNoFolder}</button></div>
        </>
      )}
      <div style={{ padding: '12px 20px', borderTop: '1px solid var(--color-divider)', borderBottom: '2px solid var(--color-divider)', fontSize: 13, display: 'grid', gridTemplateColumns: '20px 1fr', gap: '6px 8px' }}>
        <b>✎</b><span>{t.step1}</span><b>↗</b><span>{t.step2}</span><b>!</b><span>{t.step3}</span>
      </div>
      {jobs.length > 0 && (
        <>
          <div style={{ padding: '16px 20px 8px', display: 'flex', alignItems: 'baseline' }}><h6 style={{ margin: 0, flex: 1 }}>{t.session}</h6><span className="muted">{fill(t.jobSummary, { d: jobs.length - active.length, n: jobs.length })}</span></div>
          {jobs.map((j) => {
            const err = j.done && ERR.includes(j.stage);
            const r = j.res;
            const step = j.done ? 2 : STEP[j.stage] ?? 0;
            const p = j.prog;
            const progText = !p ? t.stages.reading : p.phase === 'ai-prepare' ? t.aiPrepare : p.phase === 'ai-send' ? t.aiSend : (p.pages > 1 ? fill(t.pageProg, { p: p.page, n: p.pages }) + ' · ' : '') + (p.phase === 'download' ? fill(t.stages.download, { p: p.pct }) : p.phase === 'orient' ? t.stages.orient : p.phase === 'enhance' ? t.stages.enhance : fill(t.stages.readPct, { p: p.pct ?? 0 }));
            const text = !j.done ? (j.stage === 'queued' ? t.stages.queued : progText)
              : j.stage === 'dup' ? fill(j.dupDeleted ? t.stages.dupDeleted : t.stages.dup, { id: j.dupNo }) : j.stage === 'big' ? fill(t.stages.big, { mb: limitMb }) : j.stage === 'bad' ? t.stages.bad
              : j.error === 'PDF_UNREADABLE' ? t.stages.pdfBad : j.stage === 'empty' ? t.stages.empty : j.stage === 'failed' && !r?.pageCount ? fill(t.stages.failed, { e: j.error || '' }) : '';
            const okN = r?.saved?.filter((x) => x.reason === 'confirm').length || 0;
            return (
              <div key={j.key} style={{ padding: '12px 20px', borderTop: '1px solid var(--color-divider)', display: 'flex', gap: 12 }}>
                <div className="thumb" style={{ width: 34, height: 42 }}>{j.ext}</div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="ell" style={{ fontSize: 13, fontWeight: 600 }}>{j.name}</div>
                  {text && <div style={{ fontSize: 12, marginTop: 2, color: err ? 'var(--err)' : 'var(--color-neutral-700)' }}>{text}</div>}
                  {j.done && r?.engine === 'mireld' && r.saved?.length > 0 && <div style={{ fontSize: 12, marginTop: 2, color: 'var(--color-accent-700)' }}>{t.readByAi}</div>}
                  {j.done && r?.aiFallback && <div style={{ fontSize: 12, marginTop: 2, color: '#7A5B00' }}>{fill(t.aiFellBack, { r: fallbackText(r.aiFallback) })}</div>}
                  {j.done && r?.pageCount > 0 && <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(118px, 1fr))', gap: 4, marginTop: 6, fontSize: 12 }}>
                    <span>{fill(t.sumPages, { n: r.pageCount })}</span><span>{fill(t.sumFound, { n: r.saved.length })}</span>
                    <span style={{ color: 'var(--color-accent-700)' }}>{fill(t.sumOk, { n: okN })}</span><span style={{ color: '#7A5B00' }}>{fill(t.sumCheck, { n: r.saved.length - okN })}</span>
                    {r.failedPages.length > 0 && <span style={{ color: 'var(--err)' }}>{fill(t.sumFailed, { l: r.failedPages.join(', ') })}</span>}
                    {r.blankPages.length > 0 && <span className="muted">{fill(t.sumBlank, { l: r.blankPages.join(', ') })}</span>}
                    {r.skipped > 0 && <span className="muted">{fill(t.sumSkipped, { n: r.skipped })}</span>}
                    {r.truncated && <span style={{ color: 'var(--err)' }}>{fill(t.sumTrunc, { n: r.pagesRead })}</span>}
                  </div>}
                  <div className="steps">{[0, 1, 2, 3].map((i) => <div key={i} style={{ background: err ? '#C9425F' : j.done ? (i === 3 && r?.saved?.length !== okN ? '#FFF0B3' : 'var(--rose)') : i <= step ? 'var(--color-accent)' : undefined }} />)}</div>
                  <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
                    {r?.saved?.length > 0 && <button className="btn btn-ghost" style={{ fontSize: 13, padding: '6px 0 0' }} onClick={() => (r.saved.length === 1 ? app.open(r.saved[0].id) : app.go('review'))}>{t.checkSave} →</button>}
                    {j.dupId && <button className="btn btn-ghost" style={{ fontSize: 13, padding: '6px 0 0' }} onClick={() => app.open(j.dupId)}>{t.openExisting} →</button>}
                    {j.done && j.file && <button className="btn btn-ghost" style={{ fontSize: 13, padding: '6px 0 0' }} onClick={() => retryJob(j)}>↻ {t.retryPages}</button>}
                    {j.done && j.file && <button className="btn btn-ghost" style={{ fontSize: 13, padding: '6px 0 0' }} onClick={() => retryJob(j, 90)}>↻ {t.retryRot}</button>}
                    {j.done && j.file && <button className="btn btn-ghost" style={{ fontSize: 13, padding: '6px 0 0', color: 'var(--color-text)' }} onClick={() => forget(j)}>{t.dismiss}</button>}
                  </div>
                </div>
              </div>
            );
          })}
        </>
      )}
      {capture && (
        <div className="viewer" style={{ color: '#f3f2f2' }}>
          <div style={{ padding: '8px 20px', fontSize: 13, display: 'flex', gap: 8 }}><span style={{ flex: 1, fontWeight: 600 }}>{t.previewTitle}</span><span className="chip" style={{ borderColor: '#f3f2f2' }}>{folder || '—'}</span></div>
          <div style={{ flex: 1, minHeight: 0, padding: '12px 20px' }}><img src={capture.img} alt="" /></div>
          <div style={{ padding: '12px 20px calc(20px + env(safe-area-inset-bottom))', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <button className="btn" style={{ color: '#f3f2f2', border: '1px solid #7d7979', padding: 14 }} onClick={() => { URL.revokeObjectURL(capture.img); setCapture(null); camRef.current?.click(); }}>{t.retake}</button>
            <button className="btn btn-primary" style={{ padding: 14 }} onClick={() => { setStaged((s) => [...s, capture]); setCapture(null); }}>{t.usePhoto}</button>
          </div>
        </div>
      )}
      {creditPopup && (
        <Dialog title={t.creditTitle} body={t.creditBody} wawa={<Wawa mood="stressed" size={56} />}
          actions={<button className="btn btn-primary" onClick={() => setCreditPopup(false)}>OK</button>} />
      )}
      {askFolder && (
        <Dialog title={t.askFolderTitle} body={fill(t.askFolderBody, { n: staged.length })} wawa={<Wawa mood="confused" size={56} />}
          actions={<>
            <button className="btn btn-secondary" onClick={() => setAskFolder(false)}>{t.cancel}</button>
            {FOLDERS.map((f) => <button key={f} className="btn btn-primary" onClick={() => { setFolder(f); run(f); }}>{f}</button>)}
          </>} />
      )}
    </>
  );
}
