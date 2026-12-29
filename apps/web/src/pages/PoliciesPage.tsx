import { ChangeEvent, useEffect, useMemo, useState } from "react";
import useSWR from "swr";
import { ArrowRight, BadgeCheck, FileSearch, Layers3, ShieldCheck, Sparkles, Upload } from "lucide-react";
import { type PolicyReference } from "@complylens/shared";
import { useAuth } from "../auth/useAuth";
import { deletePolicyDocument, viewPolicyFile, comparePolicyVersions, listPolicyVersions, togglePolicyReference, uploadPolicyDocument } from "../api/complianceApi";
import { NoticeBox } from "../components/common/NoticeBox";
import { WorkspaceShell } from "../layouts/WorkspaceShell";
import type { Notice } from "../types";

export function PoliciesPage() {
  const { profile } = useAuth();
  const role = profile?.role ?? "employee";
  const [notice, setNotice] = useState<Notice>(null);
  const [uploading, setUploading] = useState(false);
  const { error, data: policyVersionsData, mutate: mutatePolicyVersions } = useSWR(
    role === "admin" ? "policyVersions" : null,
    () => listPolicyVersions(),
    { fallbackData: [] }
  );

  const policyVersions = policyVersionsData as PolicyReference[];
  const starterCount = policyVersions.filter(p => p.owner === "Baseline" && !p.createdAt).length;
  const [policySearch, setPolicySearch] = useState("");
  const enabledPolicies = policyVersions.filter((policy) => policy.enabled !== false).length;
  const filteredPolicies = useMemo(() => {
    const query = policySearch.trim().toLowerCase();
    if (!query) return policyVersions;
    return policyVersions.filter((policy) => {
      const haystack = `${policy.policy} ${policy.section} ${policy.owner} v${policy.version ?? 1}`.toLowerCase();
      return haystack.includes(query);
    });
  }, [policySearch, policyVersions]);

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
      // Show a succinct confirmation; do not surface chunk details in the UI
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
    try {
      const updated = await togglePolicyReference(policy.id, !(policy.enabled ?? true));
      await mutatePolicyVersions((items) => items?.map((item) => (item.id === updated.id ? updated : item)), { revalidate: false });
      setNotice({ kind: "success", text: `${updated.policy} is now ${updated.enabled ? "enabled" : "disabled"} at version ${updated.version}.` });
    } catch (error) {
      setNotice({ kind: "error", text: `Could not update policy. ${error instanceof Error ? error.message.slice(0, 120) : ""}` });
    }
  }

  async function handleDeletePolicy(policy: PolicyReference) {
    if (!window.confirm(`Are you sure you want to delete ${policy.policy}?`)) return;
    try {
      await deletePolicyDocument(policy.policy);
      setNotice({ kind: "success", text: `${policy.policy} has been deleted.` });
      await mutatePolicyVersions();
    } catch (error) {
      setNotice({ kind: "error", text: `Could not delete policy. ${error instanceof Error ? error.message.slice(0, 120) : ""}` });
    }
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
                <p>Upload rules, check indexing and manage versions.</p>
              </div>
              {error && <p role="alert">Could not load policies.</p>}
            </div>
            {preview && <dialog className="policy-preview" ref={node => { if(node && !node.open) node.showModal(); }} onClose={() => setPreview("")}>
              <button className="primary-action" onClick={() => setPreview("")}>Close</button>
              <pre>{preview}</pre>
            </dialog>}
            {notice && <NoticeBox notice={notice} onClose={() => setNotice(null)} />}
            <div>
              <section className="policy-main-column">
                {starterCount > 0 && <p className="starter-note">
                  <strong>{starterCount} starter {starterCount === 1 ? "policy" : "policies"}</strong> included with this workspace.
                  Enabled clauses support retrieval and targeted checks. Review them against your own rules.
                  Disabling a policy removes its clauses. Basic safety and language checks stay on.
                </p>}
                <div className="policy-summary-strip">
                  <div>
                    <span className="summary-label"><Layers3 size={14} /> Policy library</span>
                    <strong>{policyVersions.length}</strong>
                    <small>Starter and uploaded policies</small>
                  </div>
                  <div>
                    <span className="summary-label"><BadgeCheck size={14} /> Enabled policies</span>
                    <strong>{enabledPolicies}</strong>
                    <small>Included in retrieval</small>
                  </div>
                  <div>
                    <span className="summary-label"><Sparkles size={14} /> Policy owners</span>
                    <strong>{Array.from(new Set(policyVersions.map((policy) => policy.owner))).filter(Boolean).length}</strong>
                    <small>{policyVersions.length ? Array.from(new Set(policyVersions.map((policy) => policy.owner))).filter(Boolean).join(" · ") : "No policies loaded yet"}</small>
                  </div>
                </div>

                <div className="policy-upload-panel">
                  <div className="policy-section-head">
                    <div>
                      <h2>Upload a policy</h2>
                    </div>
                    <label className="report-filter">Department
                      <select value={department} onChange={e => setDepartment(e.target.value)}>
                        {["All","General","Sales","Legal","HR","Finance","Security"].map(d => <option key={d}>{d}</option>)}
                      </select>
                    </label>
                  </div>
                  <label className="policy-upload-card">
                    <Upload size={22} />
                    <span>
                      <strong>{uploading ? "Uploading policy..." : "Choose a policy file"}</strong>
                      <small>PDF, DOCX, Markdown, HTML, TXT or EML</small>
                    </span>
                    <ArrowRight size={18} />
                    <input accept=".pdf,.docx,.eml,.html,.htm,.md,.txt" disabled={uploading} onChange={uploadPolicy} type="file" />
                  </label>
                </div>

                <div className="policy-table-panel">
                  <div className="policy-section-head">
                    <div>
                      <h2>Policy library</h2>
                    </div>
                    <span className="policy-count-pill">{policyVersions.length} files</span>
                  </div>
                  <div className="policy-library-toolbar">
                    <label className="policy-search-box">
                      <span>Search policies</span>
                      <input
                        aria-label="Search policies"
                        placeholder="Policy name, section, owner, version"
                        value={policySearch}
                        onChange={(event) => setPolicySearch(event.target.value)}
                      />
                    </label>
                    <button className="ghost-button" type="button" onClick={() => setPolicySearch("")}>Clear</button>
                  </div>
                  <div className="policy-table policy-table-modern">
                    {filteredPolicies.map((policy) => (
                      <article className={`policy-card ${policy.enabled === false ? "disabled" : ""}`} key={policy.id}>
                        <div className="policy-card-topline">
                          <span className="policy-owner-chip">{policy.owner === "Baseline" && !policy.createdAt ? "Starter policy" : policy.owner}</span>
                          <span className={`policy-status-pill ${policy.enabled === false ? "is-disabled" : "is-enabled"}`}>
                            {policy.enabled === false ? "Disabled" : "Enabled"}
                          </span>
                        </div>
                        <div className="policy-card-body">
                          <div>
                            <strong>{policy.policy}</strong>
                            <small>Version {policy.version ?? 1}</small>
                          </div>
                          <p className="muted">{policy.department ?? "All"} departments · {policy.enabled ? "Included in checks" : "Excluded from checks"}</p>
                        </div>
                        <div className="policy-card-actions">
                          <button className="ghost-button" onClick={() => void openPolicy(policy.policy)} type="button">
                            View clauses
                          </button>
                          <button className="ghost-button" onClick={() => void openPolicy(policy.policy, true)} type="button">
                            Compare
                          </button>
                          <button onClick={() => void togglePolicy(policy)} type="button">
                            {policy.enabled === false ? "Enable" : "Disable"}
                          </button>
                          <button className="ghost-button" onClick={() => void handleDeletePolicy(policy)} type="button">
                            Delete
                          </button>
                        </div>
                      </article>
                    ))}
                    {!filteredPolicies.length && (
                      <article className="policy-card policy-card-empty">
                        <div className="policy-card-topline">
                          <span className="policy-owner-chip">Compliance</span>
                        </div>
                        <div className="policy-card-body">
                          <div>
                            <strong>{policySearch ? "No matching policies" : "No policies loaded"}</strong>
                            <small>{policySearch ? "Clear the search to see all uploaded files." : "Upload a company policy to populate the policy library."}</small>
                          </div>
                        </div>
                      </article>
                    )}
                  </div>
                </div>
              </section>
            </div>
          </>
        )}
      </section>
    </WorkspaceShell>
  );
}
