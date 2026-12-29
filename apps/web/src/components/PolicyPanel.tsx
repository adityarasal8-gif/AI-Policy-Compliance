import { FileLock2, ShieldCheck } from "lucide-react";
import type { PolicyReference } from "@complylens/shared";

export function PolicyPanel({ policies }: { policies: PolicyReference[] }) {
  return (
    <aside className="policy-panel">
      <div className="panel-heading">
        <div>
          <span>Policy knowledge</span>
          <h2>Active rulebase</h2>
        </div>
        <ShieldCheck size={22} />
      </div>

      <div className="upload-zone">
        <FileLock2 size={22} />
        <div>
          <strong>Upload policy docs</strong>
          <span>Use the Policies tab to manage documents.</span>
        </div>
      </div>

      <div className="policy-list">
        {policies.map((policy) => (
          <article className="policy-row" key={policy.id}>
            <span>{policy.owner}</span>
            <div>
              <strong>{policy.policy}</strong>
              <p>{policy.section}</p>
            </div>
          </article>
        ))}
      </div>
    </aside>
  );
}
