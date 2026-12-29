import { FormEvent, useState } from "react";
import useSWR from "swr";
import { Bell, Gauge, Palette, ShieldCheck, SlidersHorizontal, UserPlus, UsersRound } from "lucide-react";
import { useAuth } from "../auth/useAuth";
import { sendEmailVerification } from "firebase/auth";

import { connectGmail, disconnectGmail, inviteEmployee, listEmployees, saveCompanySettings, updateEmployeeStatus } from "../api/complianceApi";
import { NoticeBox } from "../components/common/NoticeBox";
import { PanelTitle } from "../components/common/PanelTitle";
import { WorkspaceShell } from "../layouts/WorkspaceShell";
import { maskEmail } from "../lib/privacy";
import type { Notice } from "../types";
import type { Employee } from "@complylens/shared";

const employeePreferences = [
  { title: "File checks", copy: "PDF, DOCX, email, and typed text scans stay available from Workspace.", icon: ShieldCheck },
  { title: "History", copy: "Your previous checks are listed in the History tab.", icon: Bell },
  { title: "Assigned by admin", copy: "Admins manage policy uploads, access, and company rules.", icon: UsersRound }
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
  const [notice, setNotice] = useState<Notice>(null);
  const [saving, setSaving] = useState(false);
  const [personalization, setPersonalization] = useState<Personalization>(() => loadPersonalization());
  const [code, setCode] = useState("");
  const [gmail, setGmail] = useState("");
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
      await disconnectGmail().catch(() => undefined);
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
    try {
      const employee = await inviteEmployee({ email: inviteEmail, name: inviteEmail.split("@")[0] || "New employee", department, role: "employee", sendEmail: false });
      await mutateEmployees((items) => [employee, ...(items || [])], { revalidate: false });
      setNotice({ kind: "success", text: `Invite created for ${maskEmail(employee.email)}. ${employee.emailStatus === "sent" ? "Email sent." : "Share the workspace code with this person. No email was sent."}` });
    } catch (error) {
      setNotice({ kind: "error", text: `Could not invite employee. ${error instanceof Error ? error.message.slice(0, 120) : ""}` });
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

  const profileForm = (
    <form className="settings-form" onSubmit={save}>
      <PanelTitle label={role === "admin" ? "Organization" : "Profile"} title={role === "admin" ? "Company profile" : "Employee account"} />
      <label>
        {role === "admin" ? "Organization name" : "Company"}
        <input readOnly={role !== "admin"} required maxLength={100} defaultValue={profile?.workspaceName ?? (role === "admin" ? "Workspace" : "Employee User")} name="organizationName" />
      </label>
      <label>
        Work email
        <input readOnly defaultValue={profile?.email ?? "employee@company.com"} name="email" />
      </label>
      {role === "admin" && (
        <>
          <label>
            Confidence threshold
            <input defaultValue={profile?.threshold} max="0.95" min="0.2" name="threshold" step="0.01" type="number" />
          </label>
        </>
      )}
      {role === "admin" && <button className="primary-action" disabled={saving} type="submit">
        {saving ? "Saving..." : "Save"}
      </button>}
    </form>
  );

  const personalizationPanel = (
    <section className="settings-form personalization-card">
      <PanelTitle label="Personalization" title="Workspace preferences" />
      <div className="preference-group">
        <span><Palette size={16} /> Accent color</span>
        <div className="preference-options">
          {(["indigo", "emerald", "amber"] as const).map((accent) => (
            <button className={personalization.accent === accent ? "active" : ""} key={accent} onClick={() => updatePersonalization({ accent })} type="button">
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
            <button className={personalization.density === density ? "active" : ""} key={density} onClick={() => updatePersonalization({ density })} type="button">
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
        <div className="workspace-command-bar compact-command-bar">
          <div>
            <h1>{role === "admin" ? "Admin & Profile" : "Settings & Profile"}</h1>
            <p>{role === "admin" ? "Manage people, policies, extension setup, company profile, and simple risk reports." : "Manage your employee profile and review how compliance checks work."}</p>
          </div>
          <div className="workspace-command-status">
            <span><Gauge size={15} /> Threshold {profile?.threshold}</span>
            <span><ShieldCheck size={15} /> Human review active</span>
          </div>
        </div>
        {notice && <NoticeBox notice={notice} onClose={() => setNotice(null)} />}

        <div className="connection-grid">
          <section className="ops-card settings-form">
            <PanelTitle label="Membership" title="Switch workspace" />
            {role === "admin" && <label>Workspace code for invited users
              <input readOnly onFocus={e => e.target.select()} value={profile?.workspaceId || ""} />
            </label>}
            <label>Join with an invitation
              <input value={code} onChange={e => setCode(e.target.value)} placeholder="Paste the company workspace code" />
            </label>
            {user && !user.emailVerified && <button type="button" onClick={async () => {
              try {
                await sendEmailVerification(user);
                setNotice({kind:"success",text:"Check your email, verify it and sign in again."});
              } catch { setNotice({kind:"error",text:"Verification email unavailable. Try again later."}); }
            }}>Send verification email</button>}
            <button className="primary-action" disabled={!code.trim()} onClick={() => void switchWorkspace(code)}>Join workspace</button>
            <button className="ghost-button" onClick={() => void switchWorkspace("")}>Return to my private workspace</button>
          </section>
          <section className="ops-card settings-form">
            <PanelTitle label="Gmail" title="Connect Chrome" />
            <p>Extract the <a href="/complylens-extension.zip" download>extension ZIP</a>. In chrome://extensions enable Developer mode, choose Load unpacked and select the extracted folder. Reload Gmail.</p>
            <p>Paste the scan key in the extension popup. It expires within an hour or when the server restarts. Only use sample drafts in the free preview.</p>
            <button className="primary-action" onClick={async () => {
              try { setGmail((await connectGmail()).token); }
              catch { setNotice({kind:"error",text:"Could not create a scan key."}); }
            }}>Create scan key</button>
            {gmail && <input aria-label="Gmail scan key" type="password" readOnly value={gmail} onFocus={e => e.target.select()} />}
            {gmail && <button onClick={() => void navigator.clipboard.writeText(gmail).then(() => setNotice({kind:"success",text:"Scan key copied."}), () => setNotice({kind:"error", text:"Select the key and copy it manually."}))}>Copy scan key</button>}
            <button className="ghost-button" onClick={async () => {
              try { await disconnectGmail(); setGmail(""); setNotice({kind:"success",text:"Scan key revoked."}); }
              catch { setNotice({kind:"error",text:"Could not revoke scan key."}); }
            }}>Revoke scan key</button>
          </section>
        </div>
        {role === "employee" ? (
          <div className="employee-settings-layout">
            <div className="employee-settings-top">
              {profileForm}
              {personalizationPanel}
            </div>
            <aside className="settings-side employee-settings-cards">
              {employeePreferences.map(({ title, copy, icon: Icon }) => (
                <article key={title}>
                  <Icon size={18} />
                  <div>
                    <strong>{title}</strong>
                    <span>{copy}</span>
                  </div>
                </article>
              ))}
            </aside>
          </div>
        ) : (
          <div className="settings-grid settings-grid--wide">
            <div className="profile-settings-stack">
              {profileForm}
              {personalizationPanel}
            </div>
          {role === "admin" ? (
            <div className="admin-control-stack">
              <section className="ops-card">
                <PanelTitle label="Team access" title="Assign employee login" />
                <div className="employee-invite-row">
                  <UserPlus size={18} />
                  <div>
                    <strong>Authorize a verified email</strong>
                    <select aria-label="Department" value={department} onChange={e => setDepartment(e.target.value)}>
                      {["General","Sales","Legal","Finance","Security","HR"].map(d => <option key={d}>{d}</option>)}
                    </select>
                    <input aria-label="Employee invite email" value={inviteEmail} onChange={(event) => setInviteEmail(event.target.value)} />
                  </div>
                  <button onClick={() => void submitInvite()} type="button">Authorize</button>
                </div>
                <div className="employee-table">
                  {employees.map((employee) => (
                    <article key={employee.id}>
                      <div>
                        <strong>{employee.name}</strong>
                        <span>{maskEmail(employee.email)}</span>
                      </div>
                      <span>{employee.department}</span>
                      <div className="employee-access-cell">
                        <small>{employee.emailStatus === "sent" ? "Email sent" : "Invitation created securely"}</small>
                        <span>Invite details are not shown in the admin list.</span>
                      </div>
                      <select value={employee.status} onChange={(event) => void changeEmployeeStatus(employee, event.target.value as Employee["status"])}>
                        <option value="invited">Invited</option>
                        <option value="active">Active</option>
                        <option value="disabled">Disabled</option>
                      </select>
                    </article>
                  ))}
                </div>
              </section>

            </div>
          ) : null}
          </div>
        )}
      </section>
    </WorkspaceShell>
  );
}
