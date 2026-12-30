import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { ComplianceReport } from "@complylens/shared";
import "./popup.css";

function Popup() {
  const [key,setKey] = useState("");
  const [report,setReport] = useState<ComplianceReport | null>(null);
  const [notice,setNotice] = useState("");
  const [busy,setBusy] = useState(false);
  const [expiry,setExpiry] = useState(0);
  async function device(type: string, code?: string) {
    const result = await chrome.runtime.sendMessage({type, code});
    if (result?.error) throw new Error(result.error);
    setExpiry(result?.expiresAt ?? 0);
  }
  useEffect(() => { void device("status").catch(() => setNotice("Device status unavailable.")); }, []);
  async function message(type:string, extra: object = {}) {
    const [tab] = await chrome.tabs.query({active:true,currentWindow:true});
    if (!tab?.id) throw new Error("Open Gmail first.");
    return chrome.tabs.sendMessage(tab.id, {type,...extra});
  }
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setNotice("");
    try { await action(); }
    catch (error) {
      setReport(null);
      setNotice(error instanceof Error ? error.message : "Open Gmail and reload the tab.");
    } finally { setBusy(false); }
  }
  async function scan() {
    const state = await message("scanCurrentDraft");
    if (!state?.report) throw new Error(state?.error || "Draft changed. Scan again.");
    setReport(state.report);
  }
  const paired=expiry > Date.now()/1000;
  return <main className="scan-popup">
    <header><img src="/favicon.svg" width="27" height="27" alt="" /><h2>ComplyLens</h2><span>Gmail</span></header>
    {paired ? <p className="paired">Device paired until {new Date(expiry*1000).toLocaleDateString()}</p> :
      <section>
    <strong>Connect your workspace</strong>
    <p>Get a single-use code in <a target="_blank" rel="noreferrer" href="https://capgemini-buildathon.web.app/settings#gmail">Settings → Gmail</a>. Pair only on a trusted Chrome profile.</p>
    <input type="password" value={key} onChange={e => setKey(e.target.value.trim())} placeholder="Paste pairing code" aria-label="Pairing code" />
    <button disabled={busy || !/^clx_[0-9a-f]{64}\.[\w-]{43}$/.test(key)} onClick={() => run(async () => {
      await device("pair", key);
      setKey(""); setNotice("Paired. Open a draft to scan.");
    })}>Pair device</button>
    </section>}
    {paired && <>
    <button disabled={busy} onClick={() => run(scan)}>Scan current draft</button>
    <button className="secondary" disabled={busy} onClick={() => run(async () => {
      if (expiry <= Date.now()/1000) throw new Error("Pair this device first.");
      await message("live", {enabled:true});
      await chrome.storage.session.set({live:true});
      setNotice("Live checks enabled in this Gmail tab until reload.");
    })}>Enable live checks in this tab</button>
    <button className="plain" disabled={busy} onClick={() => run(async () => {
      try { await device("forget"); } finally { setExpiry(0); }
      await message("live", {enabled:false}).catch(() => undefined);
      setReport(null); setNotice("Disconnected. Checks stopped.");
    })}>Disconnect device</button>
    </>}
    <small>Use sample drafts only. Scans send the subject and body to ComplyLens. Manual scans and rescans save a summary. Live previews are temporary.</small>
    <p role="status">{busy ? "Working…" : notice}</p>
    {report && <section>
      <strong>{report.status} · {report.score}%</strong>
      <p>{report.summary}</p>
      {report.violations.map(v => <article key={v.id}>
        <strong>{v.policySection}</strong>
        {v.highlights?.map(([start,end]) => <mark key={start}> {v.quote.slice(start,end)} </mark>)}
        <p>{v.explanation}</p><strong>Suggested rewrite{v.polishedOnDevice && " · On-device AI"}</strong><p>{v.rewrite}</p>
        <button disabled={busy} onClick={() => run(async () => {
          const result = await message("applyCurrentRewrite",{id:v.id});
          if (!result?.ok) throw new Error(result?.error || "Draft changed. Rescan to refresh.");
          const state = await message("getSnapshot");
          setReport(state.report); setNotice(state.error || "Rewrite applied.");
        })}>Apply rewrite</button>
      </article>)}
    </section>}
  </main>;
}
createRoot(document.getElementById("root")!).render(<Popup/>);
