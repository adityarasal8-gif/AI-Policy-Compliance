import { ChangeEvent, DragEvent, useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { AlertTriangle, ArrowUp, BarChart3, CheckCircle2, Database, Download, FileText, History, MailCheck, Paperclip, RefreshCw, UploadCloud, UsersRound } from "lucide-react";
import { Link } from "react-router-dom";
import {
  applyRewrite,
  type ComplianceReport,
  type Violation
} from "@complylens/shared";
import { SemanticRewrite } from "../components/SemanticRewrite";
import { NoticeBox } from "../components/common/NoticeBox";
import { getReportSummary, membership } from "../api/complianceApi";
import { analyzeDocument, analyzeUploadedDocument, listAuditEvents, listEmployees, listPolicyVersions } from "../api/complianceApi";
import { HighlightedEditor } from "../features/compliance/HighlightedEditor";
import { useAuth } from "../auth/useAuth";
import { WorkspaceShell } from "../layouts/WorkspaceShell";
import { redactDocumentName } from "../lib/privacy";
import type { Notice } from "../types";

const emptyReport: ComplianceReport = {
  score: 0,
  cleanSections: 0,
  flaggedSections: 0,
  status: "ready",
  source: "backend",
  summary: "No analysis has been run yet.",
  violations: [],
  references: []
};
const departments = ["General", "Legal", "Sales", "HR", "Security", "Finance"];

export function DashboardPage({scanner = false}: {scanner?:boolean} = {}) {
  const { profile, user } = useAuth();
  const role = profile?.role ?? "employee";
  const [selection,setSelection] = useState([0,0]);
  const [draft, setDraft] = useState("");
  const [originalText, setOriginalText] = useState("");
  const [documentName, setDocumentName] = useState("No file selected");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [report, setReport] = useState<ComplianceReport>(emptyReport);
  const [hasRun, setHasRun] = useState(false);
  const [activeId, setActiveId] = useState("");
  const [loading, setLoading] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const [department, setDepartment] = useState(profile?.department || "General");
  const [team, setTeam] = useState("Outbound");
  const { error: adminError, data: adminSummary, isLoading: adminLoading } = useSWR(
    role === "admin" && !scanner ? ["dashboardAdminSummary", user?.uid, profile?.workspaceId] : null,
    async () => {
      const [health, policies, audits, employees, summary] = await Promise.all([
        membership(),
        listPolicyVersions(),
        listAuditEvents("All"),
        listEmployees(),
        getReportSummary("admin")
      ]);
      const blockedMetric = summary?.metrics.find((m) => m.label === "High-risk checks");
      return {
        policyChunks: health.policyChunks,
        policyCount: policies.length,
        openAuditCount: audits.filter((event) => event.status === "open").length,
        employeeCount: employees.length,
        blockedBeforeSend: blockedMetric ? blockedMetric.value : 0
      };
    },
    { fallbackData: { policyChunks: 0, policyCount: 0, openAuditCount: 0, employeeCount: 0, blockedBeforeSend: 0 } }
  );

  const policyChunks = adminSummary?.policyChunks ?? 0;
  const policyCount = adminSummary?.policyCount ?? 0;
  const openAuditCount = adminSummary?.openAuditCount ?? 0;
  const employeeCount = adminSummary?.employeeCount ?? 0;
  const blockedBeforeSend = adminSummary?.blockedBeforeSend ?? 0;
  
  const fileRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (hasRun) window.scrollTo({ top: 0, behavior: "instant" });
  }, [hasRun, report]);

  const visibleViolations = report.violations;
  const activeViolation = visibleViolations.find((violation) => violation.id === activeId) ?? visibleViolations[0];
  const canAnalyze = Boolean(selectedFile || draft.trim());

  const revision = useRef(0);
  const [live, setLive] = useState<ComplianceReport | null>(null);
  const [checking, setChecking] = useState(false);
  const [liveError, setLiveError] = useState("");
  const stale = hasRun && draft !== originalText;
  useEffect(() => {
    setLive(null);
    setLiveError("");
    setChecking(false);
    if (selectedFile || !draft.trim() || loading || (hasRun && !stale)) return;
    let active = true;
    setChecking(true);
    const timer = window.setTimeout(async () => {
      try {
        const report = await analyzeDocument({text:draft, department, team, documentName:"Live preview", threshold:0.62, preview:true});
        if (active) setLive(report);
      } catch { if (active) setLiveError("Live check unavailable. Retry with Run Analysis."); }
      finally { if (active) setChecking(false); }
    }, 900);
    return () => { active = false; clearTimeout(timer); };
  }, [draft, selectedFile, loading, hasRun, stale, department, team]);

  function edit(value:string) {
    revision.current++;
    setSelection([0,0]);
    setDraft(value);
    setSelectedFile(null);
    setNotice(null);
  }

  async function runAnalysis() {
    const id = ++revision.current;
    if (!canAnalyze) {
      setNotice({ kind: "error", text: "Upload a file or type text before running analysis." });
      return;
    }

    setSelection([0,0]);
    setLoading(true);
    setNotice(null);
    try {
      if (selectedFile) {
        const result = await analyzeUploadedDocument(selectedFile, 0.62, department, team);
        if (id !== revision.current) return;
        setSelectedFile(null);
        setOriginalText(result.text);
        setDraft(result.text);
        setReport(result.report);
        setHasRun(true);
        setActiveId(result.report.violations[0]?.id ?? "");
        return;
      }

      const nextReport = await analyzeDocument({ text: draft, documentName, threshold: 0.62, department, team });
      if (id !== revision.current) return;
      setOriginalText(draft);
      setReport(nextReport);
      setHasRun(true);
      setActiveId(nextReport.violations[0]?.id ?? "");
    } catch (error) {
      if (id !== revision.current) return;
      setOriginalText(draft);
      setReport(emptyReport);
      setHasRun(false);
      setActiveId("");
      setNotice({
        kind: "error",
        text: `Check failed. ${error instanceof Error ? error.message.slice(0, 120) : ""}`
      });
    } finally {
      setLoading(false);
    }
  }

  async function selectFile(file: File) {
    const id = ++revision.current;
    setSelection([0,0]);
    setSelectedFile(file);
    setNotice(null);
    setDocumentName(file.name);
    setOriginalText("");
    setHasRun(false);
    setReport(emptyReport);
    setActiveId("");

    if (file.size <= 5000000 && /\.(txt|md)$/i.test(file.name)) {
      const text = await file.text();
      if (revision.current === id) setDraft(text);
    } else {
      setDraft("");
    }
  }

  function uploadDocument(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (file) {
      void selectFile(file);
    }
    event.target.value = "";
  }

  function handleDrag(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    event.stopPropagation();
    if (event.type === "dragenter" || event.type === "dragover") {
      event.dataTransfer.dropEffect = "copy";
      setDragActive(true);
    }
    if (event.type === "dragleave") {
      setDragActive(false);
    }
  }

  function dropDocument(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    event.stopPropagation();
    setDragActive(false);
    const file = event.dataTransfer.files?.[0];
    if (file) {
      void selectFile(file);
      return;
    }
    setNotice({ kind: "error", text: "Drop one supported document file here." });
  }

  function startNewScan() {
    revision.current++;
    setSelection([0,0]);
    setDraft("");
    setOriginalText("");
    setDocumentName("No file selected");
    setSelectedFile(null);
    setReport(emptyReport);
    setHasRun(false);
    setActiveId("");
    setNotice(null);
  }

  async function applyViolationRewrite(violation: Violation) {
    try {
      const nextDraft = applyRewrite(draft, violation);
      if (nextDraft === draft) throw new Error("Recheck the edited draft first.");
      edit(nextDraft);
    } catch (error) {
      setNotice({
        kind: "error",
        text: `Could not apply the suggestion. ${error instanceof Error ? error.message.slice(0, 120) : ""}`
      });
    }
  }

  function exportReportPdf() {
    if (!hasRun) return;
    const page = window.open("", "_blank");
    if (!page) {
      setNotice({kind:"error",text:"Allow popups to print or save a PDF."});
      return;
    }
    page.opener = null;
    page.document.title = "ComplyLens review";
    const pre = page.document.createElement("pre");
    pre.style.cssText = "white-space:pre-wrap;overflow-wrap:anywhere;font:14px/1.55 system-ui";
    pre.textContent = ["ComplyLens review", department, report.summary, new Date().toISOString(),
      ...report.violations.flatMap(v => ["", v.policyName + " · " + v.policySection, v.severity, v.ruleText, v.explanation, v.rewrite])].join("\n");
    page.document.body.appendChild(pre);
    page.print();
  }

  const liveStatus = <div aria-live="polite" className="live-check">
    {checking ? "Checking draft…" : liveError || (live ? live.summary : "")}
    {live?.violations.slice(0, 3).map(v => <div key={v.id}>
      <p>{v.severity} · {v.policySection} · {v.explanation}</p>
      {!!v.highlights?.length && <>
        {v.highlights.map(([start,end]) => <mark key={start}>{v.quote.slice(start,end)}</mark>)}
        <p>Suggested rewrite</p>
        <div>{v.rewrite}</div>
      </>}
    </div>)}
  </div>;

  if (role === "admin" && !scanner) {
    return (
      <WorkspaceShell role="admin">
        <section className="ops-dashboard simple-dashboard">
          <div className="workspace-command-bar compact-command-bar">
            <div>
              <h1>Admin Dashboard</h1>
              <p>Monitor checks and manage your workspace.</p>
            </div>
            <Link className="primary-action" to="/scan"><FileText size={16} /> Check a draft</Link>
          </div>

          {adminError ? <p role="alert">Dashboard unavailable. Please refresh.</p> :
            adminLoading ? <p role="status">Loading workspace…</p> :
            <div className="overview-links">
              <Link to="/admin/reports"><BarChart3 /><span>High-risk checks</span><strong>{blockedBeforeSend}</strong><small>View reports</small></Link>
              <Link to="/audit"><History /><span>Open events</span><strong>{openAuditCount}</strong><small>Review audit trail</small></Link>
              <Link to="/policies"><Database /><span>Policy files</span><strong>{policyCount}</strong><small>{policyChunks} active clauses</small></Link>
              <Link to="/settings"><UsersRound /><span>Employees</span><strong>{employeeCount}</strong><small>Manage access</small></Link>
            </div>}
          <section className="report-panel">
            <h2>Quick actions</h2>
            <Link className="overview-action" to="/policies">
              <UploadCloud size={20} />
              <div><strong>Upload a policy</strong><p>Choose which rules to check against your drafts.</p></div>
            </Link>
            <Link className="overview-action" to="/settings">
              <MailCheck size={20} />
              <div><strong>Connect Gmail</strong><p>Download the extension and pair your Chrome profile.</p></div>
            </Link>
          </section>
        </section>
      </WorkspaceShell>
    );
  }

  return (
    <WorkspaceShell>
      <section className="ops-dashboard work-dashboard">
        <div className="workspace-command-bar compact-command-bar">
          <div>
            <h1>{hasRun ? "Analysis results" : "Check a draft"}</h1>
            <p>{hasRun ? department + " · " + team : "Live checks run as you type. Run Analysis to save a report."}</p>
          </div>
          {hasRun && <div className="scan-actions">
            <button className="secondary-action-button" onClick={startNewScan} disabled={loading} type="button">
              <RefreshCw size={15} /> New scan
            </button>
            <button className="secondary-action-button" disabled={stale || loading} onClick={exportReportPdf} type="button">
              <Download size={15} /> Export PDF
            </button>
          </div>}
        </div>

        {notice && <NoticeBox notice={notice} onClose={() => setNotice(null)} />}
        <div className="employee-workspace-grid">
          <section className={`employee-analysis-panel ${hasRun ? "has-results" : ""}`}>
            <div className="workspace-input-stage" onDragEnter={handleDrag} onDragLeave={handleDrag} onDragOver={handleDrag} onDrop={dropDocument}>
              <div className="department-filter-row">
                <label>
                  Department
                  <select disabled={role !== "admin" || loading} value={department} onChange={(event) => setDepartment(event.target.value)}>
                    {departments.map((item) => <option key={item} value={item}>{item}</option>)}
                  </select>
                </label>
                <label>
                  Team
                  <input disabled={loading} maxLength={80} value={team} onChange={(event) => setTeam(event.target.value)} />
                </label>
              </div>
              <div
                className={`upload-dropzone-large ${selectedFile ? "is-ready" : ""} ${dragActive ? "is-dragging" : ""}`}
                onClick={() => fileRef.current?.click()}
                onDragEnter={handleDrag}
                onDragLeave={handleDrag}
                onDragOver={handleDrag}
                onDrop={dropDocument}
                role="button"
                onKeyDown={event => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    fileRef.current?.click();
                  }
                }}
                tabIndex={0}
              >
                <div className="upload-icon-ring">
                  <UploadCloud size={34} />
                </div>
                <strong>{selectedFile ? selectedFile.name : "Drop a document here"}</strong>
                <span>PDF, DOCX, TXT, MD, EML or HTML · up to 5 MB</span>
                <small>{dragActive ? "Release to attach this file" : selectedFile ? "File ready for analysis" : "Click to browse"}</small>
              </div>

              <div className="workspace-text-entry">
                <div className="composer-meta">
                  <span>
                    <FileText size={16} />
                    {selectedFile ? redactDocumentName(documentName) : "Draft"}
                  </span>
                  <span>{draft.trim().length > 1200 && "Select a passage to rewrite · "}{draft.trim().split(/\s+/).filter(Boolean).length} words</span>
                </div>
                <textarea
                  aria-label="Write or paste text for compliance analysis"
                  className="composer-textarea"
                  onSelect={event=>setSelection([event.currentTarget.selectionStart,event.currentTarget.selectionEnd])}
                  onChange={event => { edit(event.target.value); setDocumentName("Typed compliance check"); }}
                  maxLength={80000}
                  placeholder="Write or paste your draft here…"
                  value={draft}
                />
              </div>

              {!selectedFile && !loading && !hasRun && draft.trim() && selection[1]>selection[0] &&
                <SemanticRewrite key={selection.join("-")} text={draft.slice(selection[0],selection[1])} scope="the selection"
                  apply={result=>edit(draft.slice(0,selection[0])+result+draft.slice(selection[1]))}/>}
              {liveStatus}
              <input accept=".txt,.md,.pdf,.docx,.eml,.html,.htm" hidden onChange={uploadDocument} ref={fileRef} type="file" />

              <div className="analysis-action-row">
                <button className="secondary-action-button" onClick={() => fileRef.current?.click()} type="button">
                  <Paperclip size={16} />
                  Choose file
                </button>
                <button className="primary-work-action run-analysis-button" disabled={loading || !canAnalyze} onClick={() => void runAnalysis()} type="button">
                  <ArrowUp size={16} />
                  {loading ? "Running analysis..." : "Run Analysis"}
                </button>
              </div>
            </div>

            {hasRun && (
              <section className="analysis-results">
                <header className="scan-summary" role="status" data-state={stale ? "stale" : report.status}>
                  {stale ? <RefreshCw size={18} /> : report.status === "ready" ? <CheckCircle2 size={18} /> : <AlertTriangle size={18} />}
                  <div>
                    <h2>{stale ? "Draft changed" : report.status === "blocked" ? "High risk" : report.status === "ready" ? "No issues found" : "Review recommended"}</h2>
                    <p>{stale ? "Run Analysis again to update these results and export the report." : report.summary}</p>
                  </div>
                </header>

                {!!report.references?.length && !stale && (
                  <details className="retrieval-panel">
                    <summary>Retrieved clauses ({report.references.length})</summary>
                    <p>These passages provide context. A match alone does not establish a violation.</p>
                    {report.references.map(ref => <article key={ref.id}>
                      <strong>{ref.policy} · v{ref.version} · {ref.section}</strong>
                      <p>{ref.text}</p>
                    </article>)}
                  </details>
                )}
                <div className="result-workspace">
                  <div className="result-document-pane">
                    <div className="result-pane-title">
                      <FileText size={16} />
                      Original draft
                    </div>
                    <HighlightedEditor draft={originalText || draft} mode="preview" onSelectViolation={setActiveId} violations={visibleViolations} />
                  </div>

                  <div className="result-document-pane">
                    <div className="result-pane-title">
                      <FileText size={16} />
                      Editable draft
                    </div>
                    <label className="editor-pane editor-pane--input">
                      <textarea
                        aria-label="Editable compliance draft"
                        className="document-textarea"
                        onSelect={event=>setSelection([event.currentTarget.selectionStart,event.currentTarget.selectionEnd])}
                        onChange={event => edit(event.target.value)}
                        maxLength={80000}
                        placeholder="Edit the draft here after rewrites are applied."
                        value={draft}
                      />
                    </label>
                    {!loading && report.status !== "blocked" && selection[1]>selection[0] &&
                      <SemanticRewrite key={selection.join("-")} text={draft.slice(selection[0],selection[1])} scope="the selection"
                        apply={result=>edit(draft.slice(0,selection[0])+result+draft.slice(selection[1]))}/>}
                    {stale && liveStatus}
                    <div className="analysis-action-row analysis-action-row--inline">
                      <button className="primary-work-action run-analysis-button" disabled={loading || !canAnalyze} onClick={() => void runAnalysis()} type="button">
                        <ArrowUp size={16} />
                        {loading ? "Running analysis..." : "Run Analysis again"}
                      </button>
                    </div>
                  </div>

                  <div className="result-cards-pane">
                    {(visibleViolations.length ? visibleViolations : [activeViolation]).filter(Boolean).map((violation) => (
                      <article className={violation?.id === activeViolation?.id ? "result-finding-card active" : "result-finding-card"} key={violation!.id}>
                        <div className="finding-card-top">
                          <span><AlertTriangle size={14} /> {violation!.severity}</span>
                          <small>{violation!.policyName}</small>
                        </div>
                        <h3>{violation!.policySection}</h3>
                        <div className="violation-policy-line">
                          <strong>{violation!.highlights?.length ? "Flagged wording" : violation!.policyName === "Built-in check" ? "General warning" : "Policy reference"}</strong>
                          {violation!.highlights?.map(([start,end]) =>
                            <mark key={start}>{violation!.quote.slice(start,end)}</mark>)}
                          {!violation!.highlights?.length && <span>{violation!.violatedPolicy ?? `${violation!.policyName}, ${violation!.policySection}`}</span>}
                        </div>
                        <p>{violation!.explanation}</p>
                        <details><summary>Evidence</summary><p>{violation!.ruleText}</p></details>
                        <div className="rewrite-box">
                          <strong>Suggested rewrite{violation!.polishedOnDevice && " · On-device AI"}</strong>
                          <span>{violation!.rewrite}</span>
                        </div>
                        <button disabled={stale} onClick={() => applyViolationRewrite(violation!)} type="button">
                          <CheckCircle2 size={15} />
                          Apply suggestion
                        </button>
                        {!stale && !loading && report.status !== "blocked" && !report.violations.some(other=>other.id!==violation!.id && other.quote===violation!.quote) && (
                          <SemanticRewrite key={violation!.id} text={violation!.highlights?.length ? violation!.quote : violation!.rewrite}
                            scope={violation!.highlights?.length ? "this sentence" : "the policy suggestion"} reference={violation!.rewrite}
                            apply={rewrite=>void applyViolationRewrite({...violation!,rewrite})}/>
                        )}
                      </article>
                    ))}
                    {!stale && !visibleViolations.length && (
                      <article className="result-finding-card clear-finding">
                        <div className="finding-card-top">
                          <span><CheckCircle2 size={14} /> {report.status}</span>

                        </div>
                        <h3>No active violations</h3>
                        <p>Review the draft before sharing.</p>
                        {!loading && draft.trim().length <= 1200 && <SemanticRewrite key={report.id} scope="this draft" text={draft}
                          apply={replacement=>edit(draft.replace(draft.trim(),()=>replacement))}/>}
                      </article>
                    )}
                  </div>
                </div>
              </section>
            )}
            {loading && (
              <div className="analysis-skeleton" aria-label="Analysis loading">
                <span />
                <span />
                <span />
              </div>
            )}
          </section>

        </div>
      </section>
    </WorkspaceShell>
  );
}
