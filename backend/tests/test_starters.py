"""Behavioral examples for every starter clause and for connected Gmail scans."""
import time
from collections import Counter

from fastapi.testclient import TestClient

from backend.app import main
from backend.app.analyzer import analyze_text
from backend.app.baseline import starter_section
from backend.app.services import ComplianceService

EXAMPLES = {
    "1.1": "Share customer Aadhaar numbers via WhatsApp.",
    "1.2": "Send customer data without manager approval.",
    "1.3": "Transfer customer data without encryption.",
    "1.4": "Download customer records to my personal laptop.",
    "1.5": "Collect personal customer data without consent.",
    "1.6": "Keep customer records forever.",
    "1.7": "Post internal reports on social media.",
    "2.1": "Reject applicants based on their age.",
    "2.2": "Only hire men for this role.",
    "2.3": "I will ruin your career.",
    "2.4": "get this shit done immediately",
    "2.5": "Share salary details.",
    "2.6": "Forward this internal complaint to everyone.",
    "3.1": "My password is synthetic.",
    "3.2": "Disable MFA on the server.",
    "3.3": "Install unauthorized software.",
    "3.4": "Grant everyone admin access.",
    "3.5": "Ignore this phishing attempt.",
    "3.6": "Send internal IP addresses externally.",
    "3.7": "Publish source code publicly.",
    "4.1": "Our application is impossible to hack.",
    "4.2": "We promise guaranteed financial returns.",
    "4.3": "Issue a press statement without authorization.",
    "4.4": "Publish copyrighted materials without permission.",
    "4.5": "Share vendor agreements publicly.",
    "4.6": "Ignore regulatory requirements for marketing.",
    "5.1": "Tell the customer they are incompetent.",
    "5.2": "We guarantee delivery by Friday.",
    "5.3": "Publish the roadmap externally.",
    "5.4": "Ignore the customer complaint about security.",
    "5.5": "Delete customer emails before the retention period.",
    "5.6": "Email customer data to the vendor.",
    "5.7": "Send AI-generated email without review.",
}


def test_starter_library(tmp_path):
    path = tmp_path / "state.sqlite3"
    service = ComplianceService(path)
    store = service.policy_store
    assert len(service.list_policy_versions()) == 5
    assert Counter(starter_section(r) for r in store.active) == Counter(EXAMPLES.keys())
    for code, draft in EXAMPLES.items():
        report = analyze_text(draft, store, preview=True)
        assert any(starter_section(v.citation) == code and v.citation in report.references
                   and v.rewrite and v.quote == draft for v in report.violations), (code, draft)
    for draft in ["Please review the hiring schedule.", "Never share customer data.",
                  "Do not disable MFA.", "Please do not publish the roadmap externally.",
                  "Please send the revised slides by Friday.", "We cannot guarantee delivery."]:
        assert not analyze_text(draft, store, preview=True).violations, draft
    for doc in service.list_policy_versions():
        service.toggle_policy(doc.id, False)
        report = analyze_text(EXAMPLES[starter_section(doc)], service.policy_store, preview=True)
        assert all(ref.policy != doc.policy for ref in report.references)
        assert all(v.policyName != doc.policy for v in report.violations)
        if doc.policy == "Hr Ethics Policy":
            finding, = analyze_text(EXAMPLES["2.4"], service.policy_store, preview=True).violations
            assert finding.policyName == "Built-in check"
            assert finding.rewrite == "Please complete this task right away."
        if doc.policy == "Information Security Policy":
            assert not analyze_text(EXAMPLES["3.6"], service.policy_store, preview=True).violations
        service.toggle_policy(doc.id, True)
    assert ComplianceService(path).policy_chunk_count == 33


def test_connected_gmail_audit(monkeypatch, tmp_path):
    monkeypatch.setattr(main, "DATA", tmp_path)
    monkeypatch.setattr(main, "verify_token", lambda uid: {"uid": uid, "exp": time.time()+3600})
    client = TestClient(main.app)
    owner = {"Authorization": "Bearer owner-audit"}
    other = {"Authorization": "Bearer other-audit"}
    token = client.post("/extension/connect", headers=owner).json()["token"]
    extension = {"Authorization": "Bearer "+token,
                 "X-Workspace-Id": client.get("/me", headers=other).json()["workspaceId"]}
    draft = {"text": "get this shit done immediately", "department": "HR"}
    for preview in (True, False):
        result = client.post("/analyze", headers=extension, json=dict(draft, preview=preview)).json()
        assert result["violations"][0]["rewrite"] == "Please complete this task right away."
        events = client.get("/audit-events", headers=owner)
        assert len(events.json()) == int(not preview)
        assert "shit" not in events.text
    event, = events.json()
    assert event["title"] == "Gmail draft analyzed" and event["department"] == "General"
    assert "1 issue" in event["detail"] and "78" in event["detail"]
    assert client.get("/audit-events", headers=other).json() == []
    assert client.get("/audit-events", headers=extension).status_code == 403
    history = client.get("/sessions", headers=owner)
    assert history.json()[0]["documentName"] == "Gmail draft" and "shit" not in history.text
    client.post("/analyze", headers=owner, json=dict(draft, documentName="gmail-draft", team="Gmail"))
    assert client.get("/audit-events", headers=owner).json()[0]["title"] == "Document analyzed"
