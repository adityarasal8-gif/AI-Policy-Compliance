import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { ComplianceReport } from "@complylens/shared";
import "./popup.css";

function Popup() {
  const [key,setKey] = useState("");
  const [report,setReport] = useState<ComplianceReport | null>(null);
  const [notice,setNotice] = useState("");
  const [busy,setBusy] = useState(false);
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
  return <main className="scan-popup">
    <h2>ComplyLens · Gmail</h2>
    <p>Get a temporary scan key in <a target="_blank" rel="noreferrer" href="https://capgemini-buildathon.web.app/settings#gmail">Settings</a>. It stays in this browser session.</p>
    <input type="password" value={key} onChange={e => setKey(e.target.value.trim())} placeholder="Paste scan key" aria-label="Scan key" />
    <button disabled={busy || !/^clx_[\w-]{43}$/.test(key)} onClick={() => run(async () => {
      await chrome.storage.session.set({token:key,live:false});
      setKey(""); setNotice("Key saved. Open a Gmail draft and scan to verify.");
    })}>Save key</button>
    <p>Checks send the subject and body to ComplyLens. Use sample drafts only. Manual scans and rescans after a rewrite save a summary. Live previews are temporary.</p>
    <button disabled={busy} onClick={() => run(scan)}>Scan current draft</button>
    <button disabled={busy} onClick={() => run(async () => {
      if (!(await chrome.storage.session.get("token")).token) throw new Error("Save a key first.");
      await message("live", {enabled:true});
      await chrome.storage.session.set({live:true});
      setNotice("Live checks enabled in this Gmail tab until reload.");
    })}>Enable live checks in this tab</button>
    <button disabled={busy} onClick={() => run(async () => {
      await chrome.storage.session.clear();
      await message("live", {enabled:false}).catch(() => undefined);
      setReport(null); setNotice("Disconnected. Checks stopped.");
    })}>Stop and forget key</button>
    <p role="status">{busy ? "Working…" : notice}</p>
    {report && <section>
      <strong>{report.status} · {report.score}%</strong>
      <p>{report.summary}</p>
      {report.violations.map(v => <article key={v.id}>
        <strong>{v.policySection}</strong>
        {v.highlights?.map(([start,end]) => <mark key={start}> {v.quote.slice(start,end)} </mark>)}
        <p>{v.explanation}</p><strong>Suggested rewrite</strong><p>{v.rewrite}</p>
        <button disabled={busy} onClick={() => run(async () => {
          const result = await message("applyCurrentRewrite",{id:v.id});
          if (!result?.ok) throw new Error("Draft changed or formatted. Rescan or edit manually.");
          const state = await message("getSnapshot");
          setReport(state.report); setNotice(state.error || "Rewrite applied.");
        })}>Apply rewrite</button>
      </article>)}
    </section>}
  </main>;
}
createRoot(document.getElementById("root")!).render(<Popup/>);
