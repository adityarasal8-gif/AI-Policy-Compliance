import { FormEvent, useState, useEffect } from "react";
import useSWR from "swr";
import { Building2, Mail, Palette, SlidersHorizontal, UsersRound } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { useAuth } from "../auth/useAuth";
import { sendEmailVerification } from "firebase/auth";

import { gmailStatus, connectGmail, disconnectGmail, inviteEmployee, listEmployees, saveCompanySettings, updateEmployeeStatus } from "../api/complianceApi";
import { NoticeBox } from "../components/common/NoticeBox";
import { WorkspaceShell } from "../layouts/WorkspaceShell";
import { maskEmail } from "../lib/privacy";
import type { Notice } from "../types";
import type { Employee } from "@complylens/shared";

const sections = [
  { key: "workspace", title: "Workspace", icon: Building2 },
  { key: "gmail", title: "Gmail", icon: Mail },
  { key: "team", title: "Team access", icon: UsersRound },
  { key: "appearance", title: "Appearance", icon: Palette }
];

type Personalization = {
  accent: "indigo" | "emerald" | "amber";
  density: "comfortable" | "compact";
};

const defaultPersonalization: Personalization = {
  accent: "indigo",
  density: "comfortable",
};

function loadPersonalization(): Personalization {
  if (typeof window === "undefined") return defaultPersonalization;
  try {
    return { ...defaultPersonalization, ...JSON.parse(window.localStorage.getItem("complylens-personalization") ?? "{}") };
  } catch {
    return defaultPersonalization;
  }
}

export function SettingsPage() {
  const { profile, user, refresh } = useAuth();
  const role = profile?.role ?? "employee";
  const { hash } = useLocation();
  const tabs = sections.filter(item => role === "admin" || item.key !== "team");
  const current = tabs.find(item => "#" + item.key === hash)?.key ?? "workspace";
  const [notice, setNotice] = useState<Notice>(null);
  const [saving, setSaving] = useState(false);
  const [personalization, setPersonalization] = useState<Personalization>(() => loadPersonalization());
  const [code, setCode] = useState("");
  const [gmail, setGmail] = useState("");
  const {data: connection, mutate: checkConnection} = useSWR(current === "gmail" ? "gmail-status" : null, gmailStatus,
    {refreshInterval: data => data?.state === "pairing" ? 6000 : 60000});
  useEffect(() => {
    if (connection && connection.state !== "pairing") setGmail("");
  }, [connection]);
  const [busyKey, setBusyKey] = useState(false);
  const [inviting, setInviting] = useState(false);
  async function copy(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      setNotice({ kind: "success", text: label + " copied." });
    } catch {
      setNotice({ kind: "error", text: "Select the field and copy it manually." });
    }
  }

  async function changeKey(create: boolean) {
    setBusyKey(true);
    try {
      if (create) {
        setGmail((await connectGmail()).token);
        setNotice({ kind: "success", text: "Code created. Pair within five minutes." });
      } else {
        await disconnectGmail();
        setGmail("");
        setNotice({ kind: "success", text: "Connection revoked." });
      }
    } catch {
      setNotice({ kind: "error", text: "Could not change the connection. Try again." });
    } finally {
      setBusyKey(false);
      void checkConnection();
    }
  }
  const [department, setDepartment] = useState("Sales");
  const { data: employeesData, mutate: mutateEmployees } = useSWR(
    role === "admin" ? "employees" : null,
    () => listEmployees(),
    { fallbackData: [] }
  );
  const employees = employeesData as Employee[];

  const [inviteEmail, setInviteEmail] = useState("");

  async function switchWorkspace(workspace: string) {
    if (!user) return;
    const key = "workspace-" + user.uid;
    const previous = sessionStorage.getItem(key) || "";
    try {
      await disconnectGmail();
      setGmail("");
      sessionStorage.setItem(key, workspace.trim());
      await refresh();
      window.location.assign("/dashboard");
    } catch (e) {
      sessionStorage.setItem(key, previous);
      setNotice({kind:"error",text:e instanceof Error ? e.message : "Cannot open workspace."});
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setSaving(true);
    try {
      await saveCompanySettings({
        organizationId: profile?.workspaceId ?? crypto.randomUUID(),
        organizationName: String(form.get("organizationName") ?? ""),
        threshold: Number(form.get("threshold") ?? 0.62),
        activePolicySet: String(form.get("activePolicySet") ?? "seeded-enterprise-policy")
      });
      await refresh();
      setNotice({ kind: "success", text: "Workspace settings saved." });
    } catch (error) {
      setNotice({
        kind: "error",
        text: `Could not save settings. ${error instanceof Error ? error.message.slice(0, 140) : ""}`
      });
    } finally {
      setSaving(false);
    }
  }

  function updatePersonalization(next: Partial<Personalization>) {
    const updated = { ...personalization, ...next };
    setPersonalization(updated);
    window.localStorage.setItem("complylens-personalization", JSON.stringify(updated));
    setNotice({ kind: "success", text: "Workspace personalization updated." });
  }

  async function submitInvite() {
    setInviting(true);
    try {
      const employee = await inviteEmployee({ email: inviteEmail, name: inviteEmail.split("@")[0] || "New employee", department, role: "employee", sendEmail: false });
      setInviteEmail("");
      await mutateEmployees((items) => [employee, ...(items || [])], { revalidate: false });
      setNotice({ kind: "success", text: `Invite created for ${maskEmail(employee.email)}. ${employee.emailStatus === "sent" ? "Email sent." : "Share the workspace code with this person. No email was sent."}` });
    } catch (error) {
      setNotice({ kind: "error", text: `Could not invite employee. ${error instanceof Error ? error.message.slice(0, 120) : ""}` });
    } finally {
      setInviting(false);
    }
  }

  async function changeEmployeeStatus(employee: Employee, status: Employee["status"]) {
    try {
      const updated = await updateEmployeeStatus(employee.id, status);
      await mutateEmployees((items) => items?.map((item) => item.id === updated.id ? updated : item), { revalidate: false });
    } catch {
      setNotice({kind:"error",text:"Access update failed. Try again."});
    }
  }

  const personalizationPanel = (
    <section className="preference-panel">
      <h2>Appearance</h2>
      <p>These choices are saved in this browser.</p>
      <div className="preference-group">
        <span><Palette size={16} /> Accent color</span>
        <div className="preference-options">
          {(["indigo", "emerald", "amber"] as const).map((accent) => (
            <button aria-pressed={personalization.accent === accent} className={personalization.accent === accent ? "active" : ""} key={accent} onClick={() => updatePersonalization({ accent })} type="button">
              <i className={`accent-dot accent-${accent}`} />
              {accent}
            </button>
          ))}
        </div>
      </div>
      <div className="preference-group">
        <span><SlidersHorizontal size={16} /> Layout density</span>
        <div className="preference-options">
          {(["comfortable", "compact"] as const).map((density) => (
            <button aria-pressed={personalization.density === density} className={personalization.density === density ? "active" : ""} key={density} onClick={() => updatePersonalization({ density })} type="button">
              {density}
            </button>
          ))}
        </div>
      </div>
    </section>
  );

  return (
    <WorkspaceShell role={role}>
      <section className="page-panel settings-page">
        <div className="workspace-command-bar">
          <h1>Settings</h1>
        </div>
        <nav aria-label="Settings sections" className="settings-tabs">
          {tabs.map(({ key, title, icon: Icon }) => (
            <Link key={key} to={"#" + key} aria-current={current === key ? "page" : undefined} onClick={() => setNotice(null)}>
              <Icon size={16} />{title}
            </Link>
          ))}
        </nav>
        {notice && <NoticeBox notice={notice} onClose={() => setNotice(null)} />}

        <div hidden={current !== "workspace"}>
          <form className="preference-panel" onSubmit={save}>
            <h2>{role === "admin" ? "Company profile" : "My account"}</h2>
            {profile?.storage === "firestore" && <p>Firebase storage · Policies, workspace settings and audit history persist across restarts.</p>}
            <div className="settings-fields">
              <label>Organization name
                <input readOnly={role !== "admin"} required maxLength={100} defaultValue={profile?.workspaceName} name="organizationName" />
              </label>
              <label>Work email<input readOnly value={profile?.email ?? ""} /></label>
            </div>
            {role === "admin" && <>
              <label className="threshold-field">Confidence threshold
                <input required defaultValue={profile?.threshold} max="0.95" min="0.2" name="threshold" step="0.01" type="number" />
              </label>
              <p>Lower values show more potential issues. The range is 0.20 to 0.95.</p>
              <button className="primary-action" disabled={saving} type="submit">{saving ? "Saving…" : "Save changes"}</button>
            </>}
          </form>
          <section className="preference-panel">
            <h2>Switch workspace</h2>
            <p>Use a code from your administrator with a verified email. Switching disconnects Gmail.</p>
            <form className="settings-row" onSubmit={e => {e.preventDefault(); void switchWorkspace(code);}}>
              <label>Workspace code
                <input required value={code} onChange={e => setCode(e.target.value)} placeholder="Enter invitation code" />
              </label>
              <button className="secondary-action-button" disabled={!code.trim()}>Join workspace</button>
            </form>
            {user && !user.emailVerified && <button className="settings-link" type="button" onClick={async () => {
              try {
                await sendEmailVerification(user);
                setNotice({kind:"success",text:"Check your email, verify it and sign in again."});
              } catch { setNotice({kind:"error",text:"Verification email unavailable. Try again later."}); }
            }}>Send verification email</button>}
            {role === "employee" && <button className="settings-link" onClick={() => void switchWorkspace("")}>Return to my private workspace</button>}
          </section>
        </div>

        <div hidden={current !== "gmail"}>
          <section className="preference-panel">
            <h2>Gmail extension</h2>
            <p role="status">{connection?.state === "connected" && connection.expiresAt
              ? "Paired until " + new Date(connection.expiresAt * 1000).toLocaleString()
              : connection?.state === "pairing" ? "Waiting for pairing" : connection ? "No device paired to this workspace" : "Checking connection…"}</p>
            <ol className="setup-list">
              <li><a href="/complylens-extension.zip" download>Download the extension</a> and extract the ZIP.</li>
              <li>In <code>chrome://extensions</code>, enable Developer mode, choose <strong>Load unpacked</strong> and select the extracted folder.</li>
              <li>Reload Gmail. Paste the code into the ComplyLens popup and choose <strong>Pair device</strong>.</li>
            </ol>
            <div className="key-controls">
              <button className="primary-action" disabled={busyKey} onClick={() => void changeKey(true)}>Create pairing code</button>
              <button className="secondary-action-button" disabled={busyKey} onClick={() => void changeKey(false)}>Revoke connection</button>
            </div>
            {gmail && <div className="settings-row">
              <label>Gmail pairing code<input type="password" autoComplete="off" readOnly value={gmail} onFocus={e => e.target.select()} /></label>
              <button className="secondary-action-button" onClick={() => void copy(gmail, "Pairing code")}>Copy code</button>
            </div>}
            <p>Codes work once for up to five minutes. Pairing lasts 30 days across restarts. Creating another code, signing out or switching workspaces revokes the connection. Use a private Chrome profile.</p>
          </section>
          <section className="preference-panel">
            <h2>What gets saved</h2>
            <p>Checks send the subject and body to this workspace for analysis. Live previews are temporary. Manual scans and rescans after a rewrite save a summary without the draft text.</p>
            <Link to={role === "admin" ? "/audit" : "/history"}>{role === "admin" ? "View audit trail" : "View my history"}</Link>
          </section>
        </div>

        {role === "admin" && <div hidden={current !== "team"}>
          <section className="preference-panel">
            <h2>Team access</h2>
            <p>Authorize an email address, then share the workspace code privately. No invitation email is sent.</p>
            <form className="settings-row" onSubmit={e => {e.preventDefault(); void submitInvite();}}>
              <label>Employee email<input required type="email" value={inviteEmail} onChange={e => setInviteEmail(e.target.value)} placeholder="name@company.com" /></label>
              <label className="department-choice">Department
                <select value={department} onChange={e => setDepartment(e.target.value)}>
                  {["General","Sales","Legal","Finance","Security","HR"].map(d => <option key={d}>{d}</option>)}
                </select>
              </label>
              <button className="primary-action" disabled={inviting || !inviteEmail.trim()}>Authorize</button>
            </form>
            <div className="settings-row">
              <label>Workspace code for invited users<input readOnly onFocus={e => e.target.select()} value={profile?.workspaceId ?? ""} /></label>
              <button className="secondary-action-button" onClick={() => void copy(profile?.workspaceId ?? "", "Workspace code")}>Copy code</button>
            </div>
          </section>
          <section className="preference-panel">
            <h2>Members</h2>
            {!employees.length && <p>No employees have been invited yet.</p>}
            {employees.map(employee => (
              <div key={employee.id} className="settings-row member-line">
                <div><strong>{employee.name}</strong><p>{employee.department} · {maskEmail(employee.email)}</p></div>
                <select aria-label={"Access for " + employee.name} value={employee.status} onChange={e => void changeEmployeeStatus(employee, e.target.value as Employee["status"])}>
                  <option value="invited">Invited</option><option value="active">Active</option><option value="disabled">Disabled</option>
                </select>
              </div>
            ))}
          </section>
        </div>}
        {current === "appearance" && personalizationPanel}
      </section>
    </WorkspaceShell>
  );
}
