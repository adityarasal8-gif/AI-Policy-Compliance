from fastapi.testclient import TestClient
import pytest

from backend.app import main, analyzer
from backend.app.services import ComplianceService
from backend.app.policy_store import PolicyStore, chunk_text

client = TestClient(main.app)


@pytest.fixture(autouse=True)
def isolate(tmp_path, monkeypatch):
    monkeypatch.setenv("ENABLE_LLM_ANALYSIS", "false")
    monkeypatch.setattr(main, "DATA", tmp_path)
    main.services.clear()
    main.recent.clear()
    main.limits.clear()


def test_anonymous_and_bad_token_rejected(monkeypatch):
    assert client.get("/employees").status_code == 401
    monkeypatch.setattr(main, "verify_token", lambda _: 1/0)
    assert client.get("/sessions", headers={"Authorization": "Bearer invalid"}).status_code == 401


def test_workspace_and_department(monkeypatch):
    def claims(uid):
        return {"uid": uid, "email": uid+"@test.org", "email_verified": uid != "unverified"}
    monkeypatch.setattr(main, "verify_token", claims)
    owner = {"Authorization": "Bearer alice"}
    workspace = client.get("/me", headers=owner).json()["workspaceId"]
    def member(name):
        return {"Authorization": "Bearer "+name, "X-Workspace-Id": workspace}
    assert client.get("/me", headers=member("bob")).status_code == 403
    for name in ("bob", "unverified"):
        r = client.post("/employees", json={"email": name+"@test.org", "department": "HR"}, headers=owner)
        assert r.status_code == 200 and not r.json()["temporaryPassword"]
        if name == "bob":
            employee_id = r.json()["id"]
    assert client.get("/me", headers=member("unverified")).status_code == 403
    bob = member("bob")
    assert client.get("/employees", headers=bob).status_code == 403
    assert client.get("/me", headers=bob).json()["department"] == "HR"
    client.post("/analyze", headers=owner, json={"text": "Owner draft"})
    assert not client.get("/reports/summary?role=admin", headers=bob).json()["recentSessions"]
    payload = {"text": "My password is not-for-history.", "department": "Finance"}
    assert client.post("/analyze", headers=bob, json=dict(payload, preview=True)).json()["status"] == "blocked"
    assert not client.get("/sessions", headers=bob).json()
    client.post("/analyze", headers=bob, json=payload)
    history = client.get("/sessions", headers=bob)
    assert "not-for-history" not in history.text and history.json()[0]["department"] == "HR"
    assert client.patch(f"/employees/{employee_id}/status?status=disabled", headers=owner).is_success
    assert client.get("/sessions", headers=bob).status_code == 403


def test_index_lifecycle(tmp_path):
    path = tmp_path / "test.db"
    service = ComplianceService(path)
    assert service.policy_chunk_count > 20
    service.upload_policy("legacyterm", "Test", "Clause", "Legal")
    service.upload_policy("Privateword. " * 120, "Test", "Clause", "Legal", "HR")
    store = service.policy_store
    assert not store.retrieve("legacyterm")
    assert not store.retrieve("Privateword", department="Sales")
    assert len(store.retrieve("Privateword", department="HR")) > 1
    target = next(r for r in service.list_policy_versions() if r.policy == "Test")
    assert service.toggle_policy(target.id, False).version == 2
    assert not ComplianceService(path).policy_store.retrieve("Privateword")
    service.delete_policy("Test")
    assert not any(r.policy == "Test" for r in ComplianceService(path).policy_store.references)


def test_chunk_boundaries_and_custom_rule():
    parts = chunk_text("x"*1500)
    assert len(parts) == 3 and max(map(len, parts)) == 700
    store = PolicyStore()
    store.add_policy_text("Section 9.1\nNever publish project Falcon.", "Secrecy", department="HR")
    report = analyzer.analyze_text("I will publish project Falcon.", store, department="HR")
    assert report.violations[0].policySection == "Section 9.1"
    for text, dept in [("Never publish project Falcon.", "HR"), ("I will publish project Falcon.", "IT")]:
        report = analyzer.analyze_text(text, store, department=dept)
        assert not report.violations
        if dept == "IT":
            assert not report.references


def test_fail_closed_model_and_citations(monkeypatch):
    store = PolicyStore()
    store.load_seed_policies()
    monkeypatch.setenv("ENABLE_LLM_ANALYSIS", "true")
    monkeypatch.setenv("GROQ_API_KEY", "test")
    def model(text, refs):
        return [analyzer.Finding(quote=text, reference_id="invented", explanation="x", rewrite="y")]
    monkeypatch.setattr(analyzer, "model_findings", model)
    assert analyzer.analyze_text("Customer meeting", store).status == "review"
    monkeypatch.setattr(analyzer, "model_findings", lambda *_: [])
    assert analyzer.analyze_text("We guarantee delivery.", store).violations
    def fail(*_):
        raise ValueError
    monkeypatch.setattr(analyzer, "model_findings", fail)
    assert "unavailable" in analyzer.analyze_text("Customer meeting", store).summary
    report = analyzer.analyze_text("Password: red. Email customer data to the vendor. We guarantee delivery.", store)
    assert len(report.violations) == 3 and report.status == "blocked"
    assert report.violations[0].policySection.startswith("Policy 3.1")


def test_extension_is_scoped_and_revocable(monkeypatch):
    import time
    monkeypatch.setattr(main, "verify_token", lambda uid: {"uid":uid, "exp":time.time()+3600})
    headers = {"Authorization": "Bearer user"}
    token = client.post("/extension/connect", headers=headers).json()["token"]
    extension = {"Authorization": "Bearer " + token}
    assert client.get("/policies", headers=extension).status_code == 403
    assert client.post("/analyze", headers=extension, json={"text":"Password: fake"}).json()["status"] == "blocked"
    client.delete("/extension/connect", headers=headers)
    assert client.post("/analyze", headers=extension, json={"text":"Test"}).status_code == 401
