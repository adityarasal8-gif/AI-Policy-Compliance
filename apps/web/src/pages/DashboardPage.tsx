import { ChangeEvent, DragEvent, useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { AlertTriangle, ArrowUp, BarChart3, CheckCircle2, Database, Download, FileText, History, KeyRound, MailCheck, Paperclip, RefreshCw, ShieldCheck, UploadCloud, UsersRound } from "lucide-react";
import { Link } from "react-router-dom";
import {
  applyRewrite,
  type ComplianceReport,
  type Violation
} from "@complylens/shared";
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
  const { profile } = useAuth();
  const role = profile?.role ?? "employee";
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
    role === "admin" && !scanner ? "dashboardAdminSummary" : null,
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
        setNotice({ kind: "success", text: `Analysis completed for ${redactDocumentName(selectedFile.name)}.` });
        return;
      }

      const nextReport = await analyzeDocument({ text: draft, documentName, threshold: 0.62, department, team });
      if (id !== revision.current) return;
      setOriginalText(draft);
      setReport(nextReport);
      setHasRun(true);
      setActiveId(nextReport.violations[0]?.id ?? "");
      setNotice({ kind: "success", text: "Analysis complete. Review the results below." });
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
    setSelectedFile(file);
    setDocumentName(file.name);
    setOriginalText("");
    setHasRun(false);
    setReport(emptyReport);
    setActiveId("");
    setNotice({ kind: "success", text: `${redactDocumentName(file.name)} is ready. Click Run Analysis to scan it.` });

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

  function startNextUpload() {
    revision.current++;
    setDraft("");
    setOriginalText("");
    setDocumentName("No file selected");
    setSelectedFile(null);
    setReport(emptyReport);
    setHasRun(false);
    setActiveId("");
    setNotice(null);
    fileRef.current?.click();
  }

  async function applyViolationRewrite(violation: Violation) {
    try {
      const nextDraft = applyRewrite(draft, violation);
      if (nextDraft === draft) throw new Error("Recheck the edited draft first.");
      edit(nextDraft);
      setNotice({ kind: "success", text: "Suggestion applied. Run Analysis again to update the report." });
    } catch (error) {
      setNotice({
        kind: "error",
        text: `Could not fetch backend rewrite. ${error instanceof Error ? error.message.slice(0, 120) : ""}`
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
    {stale && <strong>Draft changed. Run Analysis again to update the saved report.</strong>}
  </div>;

  if (role === "admin" && !scanner) {
    return (
      <WorkspaceShell role="admin">
        <section className="ops-dashboard simple-dashboard">
          <div className="workspace-command-bar compact-command-bar">
            <div>
              <h1>Admin Dashboard</h1>
              <p>Manage policies, employee access, audit events, and real-world integration setup from one control surface.</p>
            </div>
            <div className="workspace-command-status">
              <span><ShieldCheck size={15} /> Admin mode</span>
              <Link className="primary-action" to="/scan">Check a draft</Link>
            </div>
          </div>

          {adminError && <p role="alert">Dashboard unavailable. Please refresh.</p>}
          <div className="admin-dashboard-grid">
            <Link className="admin-dashboard-card primary" to="/policies">
              <Database size={20} />
              <span>Policy memory</span>
              <strong>{policyCount} files loaded</strong>
              <small>{policyChunks} active clauses across policy versions.</small>
            </Link>
            <Link className="admin-dashboard-card" to="/audit">
              <History size={20} />
              <span>Audit trail</span>
              <strong>{openAuditCount} open events</strong>
              <small>Review scans, rewrites, uploads, and extension activity.</small>
            </Link>
            <Link className="admin-dashboard-card" to="/settings">
              <KeyRound size={20} />
              <span>Integrations</span>
              <strong>API + Extension</strong>
              <small>Connect the Gmail extension with a temporary scan key.</small>
            </Link>
            <Link className="admin-dashboard-card" to="/settings">
              <UsersRound size={20} />
              <span>Team access</span>
              <strong>{employeeCount} employees</strong>
              <small>Invite employees and keep policy upload admin-only.</small>
            </Link>
          </div>

          <div className="admin-ops-grid">
            <section className="ops-card wide">
              <div className="admin-section-head">
                <div>
                  <span className="eyebrow">Risk overview</span>
                  <h2>Workspace activity</h2>
                </div>
                <BarChart3 size={20} />
              </div>
              <div className="admin-report-grid">
                <div><BarChart3 size={17} /><span>High-risk checks</span><strong>{blockedBeforeSend}</strong><small>checks flagged for review</small></div>
                <div><ShieldCheck size={17} /><span>Policy versions</span><strong>{policyCount}</strong><small>live records from backend storage</small></div>
                <div><AlertTriangle size={17} /><span>Open escalations</span><strong>{openAuditCount}</strong><small>need reviewer decision</small></div>
              </div>
            </section>
            <section className="ops-card">
              <div className="admin-section-head">
                <div>
                  <span className="eyebrow">Next action</span>
                  <h2>Deploy Gmail extension</h2>
                </div>
                <MailCheck size={20} />
              </div>
              <div className="insight-list">
                <div><CheckCircle2 size={16} /> Download the extension from Settings</div>
                <div><KeyRound size={16} /> Create a scan key in Settings</div>
                <div><UsersRound size={16} /> Connect in Chrome and reload Gmail</div>
              </div>
            </section>
          </div>
        </section>
      </WorkspaceShell>
    );
  }

  return (
    <WorkspaceShell>
      <section className="ops-dashboard work-dashboard">
        <div className="workspace-command-bar compact-command-bar">
          <div>
            <h1>Compliance Workspace</h1>
            <p>Typed drafts are checked automatically after a pause. Run Analysis to save a report.</p>
          </div>
          <button className="secondary-action-button" onClick={startNextUpload} type="button">
            <RefreshCw size={15} />
            Upload next
          </button>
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
                tabIndex={0}
              >
                <div className="upload-icon-ring">
                  <UploadCloud size={34} />
                </div>
                <strong>{selectedFile ? selectedFile.name : "Drop a document here"}</strong>
                <span>PDF, DOCX, TXT, MD, EML or HTML · up to 5 MB</span>
                <small>{dragActive ? "Release to attach this file" : selectedFile ? "File ready for analysis" : "Click the box or drag a file onto it"}</small>
              </div>

              <div className="workspace-text-entry">
                <div className="composer-meta">
                  <span>
                    <FileText size={16} />
                    {redactDocumentName(documentName)}
                  </span>
                  <span>{draft.trim().split(/\s+/).filter(Boolean).length} words</span>
                </div>
                <textarea
                  aria-label="Write or paste text for compliance analysis"
                  className="composer-textarea"
                  onChange={event => { edit(event.target.value); setDocumentName("Typed compliance check"); }}
                  maxLength={80000}
                  placeholder="Write or paste text here if you do not want to upload a file."
                  value={draft}
                />
              </div>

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
                <div className="analysis-results-head">
                  <div>
                    <span className="eyebrow">Analysis result</span>
                    <p>{report.summary}</p>
                    <h2>{stale ? "Previous scan" : visibleViolations.length ? `${visibleViolations.length} policy issue${visibleViolations.length === 1 ? "" : "s"} found` : "No risky language found"}</h2>
                  </div>
                  <button className="secondary-action-button" onClick={startNextUpload} type="button">
                    <UploadCloud size={15} />
                    Upload another
                  </button>
                  <button className="secondary-action-button" disabled={stale} onClick={exportReportPdf} type="button">
                    <Download size={15} />
                    Export PDF
                  </button>
                </div>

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
                      Original document with highlighted risks
                    </div>
                    <HighlightedEditor draft={originalText || draft} mode="preview" onSelectViolation={setActiveId} violations={visibleViolations} />
                  </div>

                  <div className="result-document-pane">
                    <div className="result-pane-title">
                      <FileText size={16} />
                      Editable draft
                    </div>
                    <label className="editor-pane editor-pane--input">
                      <span>Draft</span>
                      <textarea
                        aria-label="Editable compliance draft"
                        className="document-textarea"
                        onChange={event => edit(event.target.value)}
                        maxLength={80000}
                        placeholder="Edit the draft here after rewrites are applied."
                        value={draft}
                      />
                    </label>
                    {liveStatus}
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
                          <small>{Math.round(violation!.confidence * 100)}% confidence</small>
                        </div>
                        <h3>{violation!.policySection}</h3>
                        <div className="violation-policy-line">
                          <strong>{violation!.highlights?.length ? "Flagged wording" : "Violated policy"}</strong>
                          {violation!.highlights?.map(([start,end]) =>
                            <mark key={start}>{violation!.quote.slice(start,end)}</mark>)}
                          <span>{violation!.violatedPolicy ?? `${violation!.policyName}, ${violation!.policySection}`}</span>
                        </div>
                        <p>{violation!.explanation}</p>
                        <details><summary>Evidence</summary><p>{violation!.ruleText}</p></details>
                        <div className="rewrite-box">
                          <strong>Suggested rewrite</strong>
                          <span>{violation!.rewrite}</span>
                        </div>
                        <button disabled={stale} onClick={() => applyViolationRewrite(violation!)} type="button">
                          <CheckCircle2 size={15} />
                          Apply suggestion
                        </button>
                      </article>
                    ))}
                    {!stale && !visibleViolations.length && (
                      <article className="result-finding-card">
                        <div className="finding-card-top">
                          <span><CheckCircle2 size={14} /> {report.status}</span>
                          <small>Review before sending</small>
                        </div>
                        <h3>No active violations</h3>
                        <p>{report.summary}</p>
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
