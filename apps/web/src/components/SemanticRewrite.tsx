import {useState} from "react";
import {editError, semanticEdit} from "@complylens/shared";
import {requestEdit} from "../api/complianceApi";

type Props = {text:string; reference?:string; apply:(next:string)=>void; scope:string};

export function SemanticRewrite({text, reference, apply, scope}:Props) {
  const [proposal,setProposal] = useState("");
  const [message,setMessage] = useState("");
  const [busy,setBusy] = useState(false);

  async function run() {
    setBusy(true);
    setMessage("");
    try {
      setProposal(await semanticEdit(text,requestEdit,reference));
    } catch (err) {
      setMessage(editError(err));
    } finally {
      setBusy(false);
    }
  }
  return <div className="semantic-edit">
    {proposal ? <>
      <div className="rewrite-box"><strong>AI rewrite · Groq</strong><span>{proposal}</span></div>
      <button type="button" className="secondary-action-button" onClick={()=>apply(proposal)}>Apply AI edit</button>
      <small>Review the meaning and recheck the draft after applying.</small>
    </> : <>
      <button className="secondary-action-button" type="button" disabled={busy} onClick={()=>void run()}>{busy?"Rewriting…":"Rewrite with AI"}</button>
      <small>Shares {scope} with Groq. Use only non-sensitive text.</small>
    </>}
    {message && <small role="status">{message}</small>}
  </div>;
}
