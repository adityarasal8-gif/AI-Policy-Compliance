import { useState } from "react";
import { Link } from "react-router-dom";
import useSWR from "swr";
import { ArrowUpRight } from "lucide-react";
import type { ReportSummary } from "@complylens/shared";
import { useAuth } from "../auth/useAuth";
import { getReportSummary } from "../api/complianceApi";
import { WorkspaceShell } from "../layouts/WorkspaceShell";

const departments = ["All", "General", "Legal", "Sales", "HR", "Security", "Finance"];

function Breakdown({ title, items }: { title: string; items: ReportSummary["departmentRisk"] }) {
  return (
    <section className="report-panel">
      <h2>{title}</h2>
      <p>Share of findings across the last 50 checks</p>
      {items.map(item => (
        <div className="breakdown" key={item.label}>
          <span>{item.label}</span>
          <strong>{item.value}%</strong>
          <div><i style={{ width: item.value + "%" }} /></div>
        </div>
      ))}
      {!items.length && <p className="report-empty">No findings for this selection.</p>}
    </section>
  );
}

function ReportContent({ summary }: { summary: ReportSummary }) {
  const admin = summary.role === "admin";
  const maxTrend = Math.max(...summary.trend, 1);
  return (
    <>
      <div className="report-metrics">
        {summary.metrics.map(metric => (
          <article key={metric.label}>
            <span>{metric.label}</span>
            <strong>{metric.value.toLocaleString()}{metric.suffix}</strong>
            <small>{metric.delta}</small>
          </article>
        ))}
      </div>
      <div className="report-pair">
        {admin && <Breakdown title="By department" items={summary.departmentRisk} />}
        <Breakdown title="By policy" items={summary.policyViolations} />
        {!admin && (
          <section className="report-panel">
            <h2>Recent drafts</h2>
            {summary.recentSessions.map(session => (
              <div key={session.id} className="report-line">
                <span>{new Date(session.createdAt).toLocaleString()}</span>
                <strong>{session.flaggedSections} findings</strong>
              </div>
            ))}
            {!summary.recentSessions.length && <p>No drafts checked yet.</p>}
            <Link to="/history">View history <ArrowUpRight size={15} /></Link>
          </section>
        )}
      </div>
      <section className="report-panel">
        <header>
          <h2>{admin ? "Review queue" : "Writing suggestions"}</h2>
          <Link to={admin ? "/audit" : "/employee"}>{admin ? "Audit trail" : "Check a draft"} <ArrowUpRight size={15} /></Link>
        </header>
        {summary.actionPlan.map((item, index) => (
          <article className="queue-item" key={index}>
            <span data-priority={item.priority}>{item.priority}</span>
            <div><strong>{item.label}</strong><p>{item.detail}</p></div>
            <small>{item.owner}</small>
          </article>
        ))}
        {!summary.actionPlan.length && <p>No pending actions.</p>}
      </section>
      <div className="report-pair">
        <section className="report-panel">
          <h2>Findings by date</h2>
          <p>Last 50 checks, grouped by scan date</p>
          {summary.trendDates?.map((date, index) => (
            <div className="trend-row" key={date}>
              <time dateTime={date}>{date}</time>
              <div><i style={{ width: (summary.trend[index] / maxTrend) * 100 + "%" }} /></div>
              <strong>{summary.trend[index]}</strong>
            </div>
          ))}
          {!summary.trendDates?.length && <p className="report-empty">No scan dates available.</p>}
        </section>
        <section className="report-panel">
          <h2>{admin ? "Audit evidence" : "Recent outcomes"}</h2>
          {summary.evidenceExports.map((item, index) => (
            <div key={index} className="report-line">
              <span>{admin ? item.title : item.detail}</span><strong>{item.value}</strong>
            </div>
          ))}
          {!summary.evidenceExports.length && <p>No results yet.</p>}
        </section>
      </div>
    </>
  );
}

export function AnalyticsPage() {
  const { profile, user } = useAuth();
  const role = profile?.role === "admin" ? "admin" : "employee";
  const [department, setDepartment] = useState("All");
  const { error, data, mutate } = useSWR(
    ["reportSummary", user?.uid, profile?.workspaceId, role, department],
    () => getReportSummary(role, department)
  );
  return (
    <WorkspaceShell role={role}>
      <section className="ops-dashboard simple-dashboard reports">
        <div className="workspace-command-bar">
          <div>
            <h1>{role === "admin" ? "Reports" : "My reports"}</h1>
            <p>{role === "admin" ? "Checks, findings and open reviews across your workspace." : "Your recent checks and suggested changes."}</p>
          </div>
          {role === "admin" && (
            <label className="report-filter">Department
              <select value={department} onChange={event => setDepartment(event.target.value)}>
                {departments.map(item => <option key={item} value={item}>{item === "All" ? "All departments" : item}</option>)}
              </select>
            </label>
          )}
        </div>
        {error ? <p role="alert">Reports unavailable. <button onClick={() => void mutate()}>Try again</button></p>
          : data ? <ReportContent summary={data} /> : <p role="status">Loading reports…</p>}
      </section>
    </WorkspaceShell>
  );
}
