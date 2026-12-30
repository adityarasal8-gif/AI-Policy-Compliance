import { ChangeEvent, useEffect, useMemo, useState } from "react";
import useSWR from "swr";
import { FileText, Search, ShieldCheck, Trash2, Upload } from "lucide-react";
import { type PolicyReference } from "@complylens/shared";
import { useAuth } from "../auth/useAuth";
import { deletePolicyDocument, viewPolicyFile, comparePolicyVersions, listPolicyVersions, togglePolicyReference, uploadPolicyDocument } from "../api/complianceApi";
import { NoticeBox } from "../components/common/NoticeBox";
import { WorkspaceShell } from "../layouts/WorkspaceShell";
import type { Notice } from "../types";

export function PoliciesPage() {
  const { profile, user } = useAuth();
  const role = profile?.role ?? "employee";
  const [notice, setNotice] = useState<Notice>(null);
  const [uploading, setUploading] = useState(false);
  const { error, data: policyVersionsData, mutate: mutatePolicyVersions } = useSWR(
    role === "admin" ? ["policyVersions", user?.uid, profile?.workspaceId] : null,
    () => listPolicyVersions(),
    { fallbackData: [] }
  );

  const policyVersions = policyVersionsData as PolicyReference[];
  const [filter, setFilter] = useState("All");
  const [changing, setChanging] = useState(false);
  const busy = uploading || changing;
  const [policySearch, setPolicySearch] = useState("");
  const enabledPolicies = policyVersions.filter((policy) => policy.enabled !== false).length;
  const filteredPolicies = useMemo(() => {
    const query = policySearch.trim().toLowerCase();

    return policyVersions.filter((policy) => {
      if (filter === "Enabled" && !policy.enabled) return false;
      if (filter === "Disabled" && policy.enabled) return false;
      if (filter === "Starter" && (policy.owner !== "Baseline" || policy.createdAt)) return false;
      if (filter === "Uploaded" && !policy.createdAt) return false;
      const haystack = `${policy.policy} ${policy.section} ${policy.department} ${policy.owner} v${policy.version ?? 1}`.toLowerCase();
      return haystack.includes(query);
    });
  }, [policySearch, policyVersions, filter]);

  const [preview, setPreview] = useState("");
  const [department, setDepartment] = useState("All");
  async function openPolicy(policy: string, compare = false) {
    try {
      if (compare) {
        const result = await comparePolicyVersions(policy);
        setPreview([policy, "New terms · " + result.addedTerms.join(", "), "Removed terms · " + result.removedTerms.join(", "),
          "Current version", result.latestText, "Previous version", result.previousText || "No previous version"].join("\n\n"));
      } else {
        const result = await viewPolicyFile(policy);
        setPreview(policy + "\n\n" + result.text);
      }
    } catch { setNotice({kind:"error", text:"Policy unavailable. Refresh and try again."}); }
  }

  async function uploadPolicy(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setNotice(null);
    try {
      await uploadPolicyDocument(file, department);
      await mutatePolicyVersions();
      setFilter("All");
      setPolicySearch("");
      setNotice({ kind: "success", text: `Uploaded ${file.name} — available in the policy library.` });
    } catch (error) {
      setNotice({
        kind: "error",
        text: `Policy upload failed. ${error instanceof Error ? error.message.slice(0, 120) : ""}`
      });
    } finally {
      event.target.value = "";
      setUploading(false);
    }
  }

  async function togglePolicy(policy: PolicyReference) {
    setChanging(true);
    try {
      const updated = await togglePolicyReference(policy.id, !(policy.enabled ?? true));
      await mutatePolicyVersions((items) => items?.map((item) => (item.id === updated.id ? updated : item)), { revalidate: false });
      setNotice({ kind: "success", text: `${updated.policy} is now ${updated.enabled ? "enabled" : "disabled"} at version ${updated.version}.` });
    } catch (error) {
      setNotice({ kind: "error", text: `Could not update policy. ${error instanceof Error ? error.message.slice(0, 120) : ""}` });
    } finally { setChanging(false); }
  }

  async function handleDeletePolicy(policy: PolicyReference) {
    if (!window.confirm(`Are you sure you want to delete ${policy.policy}?`)) return;
    setChanging(true);
    try {
      await deletePolicyDocument(policy.policy);
      setNotice({ kind: "success", text: `${policy.policy} has been deleted.` });
      await mutatePolicyVersions();
    } catch (error) {
      setNotice({ kind: "error", text: `Could not delete policy. ${error instanceof Error ? error.message.slice(0, 120) : ""}` });
    } finally { setChanging(false); }
  }

  return (
    <WorkspaceShell role={role}>
      <section className="page-panel simple-dashboard">
        {role !== "admin" ? (
          <div className="restricted-panel">
            <ShieldCheck size={28} />
            <h1>Admin access required</h1>
            <p>Policy uploads are only available to compliance admins. Employee accounts can run checks and review their own history.</p>
          </div>
        ) : (
          <>
            <div className="workspace-command-bar compact-command-bar policies-command-bar">
              <div>
                <h1>Policies</h1>
                <p>{enabledPolicies} of {policyVersions.length} enabled · Only the newest version of each enabled file is used.</p>
              </div>
              {error && <p role="alert">Could not load policies.</p>}
            </div>
            {preview && <dialog className="policy-preview" ref={node => { if(node && !node.open) node.showModal(); }} onClose={() => setPreview("")}>
              <button className="primary-action" onClick={() => setPreview("")}>Close</button>
              <pre>{preview}</pre>
            </dialog>}
            {notice && <NoticeBox notice={notice} onClose={() => setNotice(null)} />}
            <section className="library-upload" aria-label="Upload policy">
              <div>
                <h2>Add a policy</h2>
                <p>PDF, DOCX, TXT, MD, HTML or EML · 5 MB and 250,000 characters max</p>
              </div>
              <label>Department
                <select value={department} disabled={busy} onChange={e => setDepartment(e.target.value)}>
                  {["All","General","Sales","Legal","HR","Finance","Security"].map(d =>
                    <option key={d} value={d}>{d === "All" ? "All departments" : d}</option>)}
                </select>
              </label>
              <label className="policy-upload-card" aria-busy={uploading}>
                <Upload size={16} /> {uploading ? "Indexing…" : "Upload file"}
                <input accept=".pdf,.docx,.eml,.html,.htm,.md,.txt" disabled={busy} onChange={uploadPolicy} type="file" />
              </label>
            </section>
            <section className="policy-list" aria-label="Policy library">
              <div className="library-controls">
                <label><Search size={16} />
                  <input type="search" aria-label="Search policies" placeholder="Search by policy or department"
                    value={policySearch} onChange={e => setPolicySearch(e.target.value)} />
                </label>
                <select aria-label="Filter policies" value={filter} onChange={e => setFilter(e.target.value)}>
                  {["All", "Enabled", "Disabled", "Starter", "Uploaded"].map(item =>
                    <option key={item} value={item}>{item} policies</option>)}
                </select>
              </div>
              {filteredPolicies.map(policy => (
                <article className="library-row" key={policy.id}>
                  <FileText size={19} aria-hidden />
                  <div>
                    <button className="library-name" onClick={() => void openPolicy(policy.policy)}>{policy.policy}</button>
                    <small>{policy.owner === "Baseline" && !policy.createdAt ? "Starter" : "Uploaded"} · {policy.department === "All" ? "All departments" : policy.department} · v{policy.version ?? 1}</small>
                  </div>
                  <div className="library-actions">
                    <button role="switch" aria-label={"Use " + policy.policy} aria-checked={!!policy.enabled}
                      disabled={busy} onClick={() => void togglePolicy(policy)}>
                      <span />{policy.enabled ? "Enabled" : "Disabled"}
                    </button>
                    <button onClick={() => void openPolicy(policy.policy)}>View</button>
                    {(policy.version ?? 1) > 1 && <button onClick={() => void openPolicy(policy.policy, true)}>Compare</button>}
                    <button className="library-delete" title="Delete policy" aria-label={"Delete " + policy.policy}
                      disabled={busy} onClick={() => void handleDeletePolicy(policy)}><Trash2 size={16} /></button>
                  </div>
                </article>
              ))}
              {!filteredPolicies.length && <p className="library-empty">{policyVersions.length ? "No matches. Try another filter or search." : "No policies to show."}</p>}
            </section>
            <p className="library-hint">Switch off starter policies to check your own uploads. Sensitive data and language checks stay on. Upload the same filename to add a version.</p>
          </>
        )}
      </section>
    </WorkspaceShell>
  );
}
