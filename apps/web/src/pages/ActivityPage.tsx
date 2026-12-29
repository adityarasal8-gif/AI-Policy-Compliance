import { useMemo, useState } from "react";
import { Activity, CheckCircle2, Download, FileText, RefreshCw, ShieldCheck } from "lucide-react";
import useSWR from "swr";
import { useAuth } from "../auth/useAuth";
import { PanelTitle } from "../components/common/PanelTitle";
import { WorkspaceShell } from "../layouts/WorkspaceShell";
import { listAuditEvents, listSavedSessions, markAuditEventReviewed } from "../api/complianceApi";
import { maskSensitiveText, redactDocumentName } from "../lib/privacy";
import type { AuditEvent, SavedSession } from "@complylens/shared";

type AuditEventRow = AuditEvent & { tone?: string };
const departments = ["All", "General", "Legal", "Sales", "HR", "Security", "Finance"];

export function ActivityPage() {
  const { profile } = useAuth();
  const role = profile?.role ?? "employee";
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<"all" | "open" | "reviewed">("all");
  const [gmailOnly, setGmailOnly] = useState(false);
  const [department, setDepartment] = useState("All");

  const { error: auditError, data: auditEventsData, mutate: mutateAuditEvents, isLoading: loadingAudits, isValidating } = useSWR(
    role === "admin" ? ["auditEvents", department] : null,
    () => listAuditEvents(department),
    { fallbackData: [], refreshInterval: 15000 }
  );

  const { error: sessionError, data: savedSessionsData, isLoading: loadingSessions } = useSWR(
    role === "employee" ? ["savedSessions", department] : null,
    () => listSavedSessions(department),
    { fallbackData: [] }
  );

  const auditEvents = auditEventsData as AuditEventRow[];
  const savedSessions = savedSessionsData as SavedSession[];

  const visibleAuditEvents = useMemo(
    () => auditEvents.filter(event =>
      (!gmailOnly || (event.eventType === "scan" && event.owner === "Gmail extension"))
        && (filter === "all" || event.status === filter)),
    [auditEvents, filter, gmailOnly]
  );

  const isLoading = role === "admin" ? loadingAudits : loadingSessions;

  async function markReviewed(id: string) {
    setError("");
    try {
      const updated = await markAuditEventReviewed(id);
      await mutateAuditEvents((events) => events?.map((event) => event.id === id ? updated : event), { revalidate: false });
    } catch {
      setError("Review could not be saved. Retry.");
    }
  }

  function exportAudit() {
    const csv = [
      "title,detail,source,department,status,time",
      ...visibleAuditEvents.map(event => [event.title, event.detail, event.owner, event.department, event.status, event.time]
        .map(value => '"' + (value === event.time ? value : maskSensitiveText(value)).replace(/^\s*[=+@-]/, m => "'" + m).replace(/"/g, '""') + '"').join(","))
    ].join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "complylens-audit-trail.csv";
    anchor.click();
    URL.revokeObjectURL(url);
  }

  return (
    <WorkspaceShell role={role}>
      <section className="ops-dashboard simple-dashboard">
        <div className="workspace-command-bar compact-command-bar">
          <div>
            <h1>{role === "admin" ? "Audit Trail" : "Session History"}</h1>
            <p>{role === "admin" ? "Review decisions and export workspace activity." : "See your previous compliance checks and what happened in each one."}</p>
          </div>
          {role === "admin" && <div className="scan-actions">
            <button className="secondary-action-button" disabled={isValidating} onClick={() => void mutateAuditEvents()} type="button">
              <RefreshCw size={15} /> Refresh
            </button>
            <button className="secondary-action-button" disabled={!visibleAuditEvents.length} onClick={exportAudit} type="button">
              <Download size={15} /> Export CSV
            </button>
          </div>}
        </div>

        {(error || auditError || sessionError) && <p role="alert">{error || "Could not load activity."}</p>}
        {role === "employee" ? (
          <div className="intelligence-grid intelligence-grid--balanced">
            <section className="ops-card wide">
              <PanelTitle label="Your checks" title="Recent compliance history" />
              <div className="activity-feed">
                {savedSessions.length ? savedSessions.map((session) => (
                  <article className="activity-item tone-good" key={session.id}>
                    <FileText size={16} />
                    <div>
                      <strong>{redactDocumentName(session.documentName)}</strong>
                      <span>{session.department} · {session.team} · score {session.score}</span>
                    </div>
                    <time>{new Date(session.createdAt).toLocaleDateString()}</time>
                  </article>
                )) : (
                  <article className="activity-item tone-good">
                    <FileText size={16} />
                    <div>
                      <strong>No saved checks yet</strong>
                      <span>Run a real analysis from Gmail or the workspace and it will appear here.</span>
                    </div>
                  </article>
                )}
              </div>
            </section>
            <section className="ops-card">
              <PanelTitle label="Status" title="Simple summary" />
              <div className="insight-list">
                <div><CheckCircle2 size={16} /> {savedSessions.length} saved check{savedSessions.length === 1 ? "" : "s"}</div>
                <div><ShieldCheck size={16} /> {savedSessions.reduce((total, session) => total + session.report.violations.length, 0)} flagged items total</div>
                <div><Activity size={16} /> Live backend history only</div>
              </div>
            </section>
          </div>
        ) : (
          <section className="audit-log">
            <div className="log-toolbar">
              <div className="log-switch" role="group" aria-label="Review status">
                {(["all", "open", "reviewed"] as const).map(item =>
                  <button aria-pressed={filter === item} key={item} onClick={() => setFilter(item)}>{item}</button>)}
              </div>
              <div className="log-filters">
                <label>Source
                  <select value={gmailOnly ? "gmail" : "all"} onChange={e => setGmailOnly(e.target.value === "gmail")}>
                    <option value="all">All activity</option><option value="gmail">Gmail</option>
                  </select>
                </label>
                <label>Department
                  <select value={department} onChange={e => setDepartment(e.target.value)}>
                    {departments.map(item => <option key={item}>{item}</option>)}
                  </select>
                </label>
              </div>
            </div>
            <div className="log-caption">
              <span role="status">{isLoading ? "Loading activity…" : visibleAuditEvents.length + " shown · " + visibleAuditEvents.filter(event => event.status === "open").length + " open"}</span>
              <span>{gmailOnly ? "Saved scans only · Live previews excluded" : "Latest 100 events per selection"}</span>
            </div>
            {visibleAuditEvents.map(activity => (
              <article className="log-entry" key={activity.id}>
                <div className="log-description">
                  <strong>{activity.title}</strong>
                  <p>{activity.detail}</p>
                  <small>{activity.owner} · {activity.department}</small>
                </div>
                <time dateTime={activity.time}>{new Date(activity.time).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</time>
                <span className="log-status" data-state={activity.status}>{activity.status}</span>
                {activity.status === "open" &&
                  <button type="button" onClick={() => void markReviewed(activity.id)}>Mark reviewed</button>}
              </article>
            ))}
            {!isLoading && !auditError && !visibleAuditEvents.length && <p className="log-empty">
              {gmailOnly ? "No saved Gmail scans match these filters. Run a manual scan with a key from this workspace." : "No activity matches these filters."}
            </p>}
          </section>
        )}
      </section>
    </WorkspaceShell>
  );
}
