from fastapi.testclient import TestClient
import pytest

from backend.app import main, analyzer
from backend.app.services import ComplianceService
from backend.app.policy_store import PolicyStore, chunk_text

client = TestClient(main.app)


@pytest.mark.parametrize("text", [
    "This is bullshit.", "F**K off!", "You are an idiot.", "What the hell?",
    "Please do not share this sh!t.", "ＦＵＣＫ", "a$$hole", "f\u200buck you",
    "Stop being a bitch.", "F-U-C-K", "This is fucking stupid.",
])
def test_conduct_warns_without_policies_even_at_maximum_threshold(text):
    report = analyzer.analyze_text(text, PolicyStore(), threshold=1, preview=True)
    assert report.status == "review" and report.score < 100
    assert "flagged for review" in report.summary
    finding, = report.violations
    assert finding.quote == text and finding.severity == "medium"
    assert finding.highlights
    assert finding.policyName == "Built-in check" and finding.policySection == "Foul language"
    assert finding.rewrite == analyzer.rewrite_text_for_compliance(text)
    assert not analyzer.has_foul_language(finding.rewrite)


def test_conduct_highlights_original_terms_and_preserves_context():
    text = "📌 Please fix this damn report and this f\u200bucking chart by Friday."
    finding, = analyzer.analyze_text(text, PolicyStore()).violations
    encoded = finding.quote.encode("utf-16-le")
    assert [encoded[2*a:2*b].decode("utf-16-le") for a, b in finding.highlights] == ["damn", "f\u200bucking"]
    assert finding.rewrite == "📌 Please fix this report and this chart by Friday."
    assert analyzer.rewrite_text_for_compliance("This is bullshit.") == "I have concerns about this."
    assert analyzer.rewrite_text_for_compliance("You are an idiot.") == "I disagree with your approach."
    assert analyzer.rewrite_text_for_compliance("You are a fucking idiot.") == "I disagree with your approach."
    assert analyzer.rewrite_text_for_compliance("Why the fuck is this late?") == "Why is this late?"
    assert analyzer.rewrite_text_for_compliance("I'm pissed off.") == "I'm frustrated."


@pytest.mark.parametrize(("draft", "suggestion"), [
    ("get your shit together", "Let’s agree on priorities and get back on track."),
    ("Get this fucking thing done by Friday!", "Please complete this task by Friday."),
    ("do this shit immediately", "Please complete this task right away."),
    ("This shit needs to be done by 5pm", "Please complete this task by 5pm."),
    ("don't get this shit done now", "Please do not complete this task right away."),
    ("why the hell is this shit still not done?", "Could you explain what is delaying this task?"),
    ("get this shit done immediately", "Please complete this task right away."),
    ("I need this damn invoice sent to Maya by 4 PM!", "Please send this invoice to Maya by 4 PM."),
    ("Could you get the f**king deck finished by Thursday?", "Could you please finish the deck by Thursday?"),
    ("Alex, get this sh!t fixed now!", "Alex, please fix this issue right away."),
    ("Send the damn budget to Priya before noon.", "Please send the budget to Priya before noon."),
    ("Please don't send the damn proposal.", "Please don't send the proposal."),
    ("Bullshit!", "Let’s take another look at this!"),
    ("This is complete bullsh!t.", "I have concerns about this."),
    ("The proposal is crap.", "The proposal is worth revisiting."),
    ("This is a shitty idea.", "This is a questionable idea."),
    ("What the hell happened?", "What happened?"),
    ("Fuck you!", "Please give me some space!"),
    ("You stupid idiot.", "I disagree with your approach."),
    ("You fucked up.", "You made a mistake."),
    ("Why are you so stupid?", "Could you explain your reasoning?"),
    ("Finish this by Monday, idiot.", "Please finish this by Monday."),
    ("She is an idiot.", "I disagree with her approach."),
    ("I don't give a shit about this.", "I would prefer to deprioritize this."),
    ("I fucked up.", "I made a mistake."),
    ("Fix this shit by Friday.", "Please fix this issue by Friday."),
    ("Shut up.", "Please let me finish."),
    ("WTF?", "What happened?"),
    ("You're such an asshole.", "I disagree with your approach."),
    ("Please send the f**king slides.", "Please send the slides."),
    ("This is fucking bullshit.", "I have concerns about this."),
])
def test_advisory_suggestions(draft, suggestion):
    report = analyzer.analyze_text(draft, PolicyStore(), preview=True)
    assert report.status == "review"
    finding, = report.violations
    assert finding.quote == draft
    assert finding.rewrite == suggestion
    assert not analyzer.has_foul_language(suggestion)


def test_conduct_boundaries_and_other_risks():
    store = PolicyStore()
    store.load_seed_policies()
    store.add_policy_text("Use professional language.", "Conduct")
    safe = "Hello Dick, please assess the class assignment and pass it to the assistant in Scunthorpe."
    assert analyzer.analyze_text(safe, store).status == "ready"
    report = analyzer.analyze_text("Damn, my password is synthetic. We guarantee delivery.", store)
    assert report.status == "blocked"
    assert {v.severity for v in report.violations} == {"critical", "medium"}
    assert len(report.violations) == 3
    assert report.cleanSections == 0


def test_foul_language_api_paths(monkeypatch, pair_device):
    import time
    monkeypatch.setattr(main, "verify_token", lambda uid: {"uid": uid, "exp": time.time()+3600})
    headers = {"Authorization": "Bearer tester"}
    token = client.post("/extension/connect", headers=headers).json()["token"]
    body = {"text": "You are a moron."}
    _, signed = pair_device(client, token)
    live = client.post("/analyze", **signed(dict(body, preview=True)))
    assert live.json()["status"] == "review"
    assert live.json()["violations"][0]["highlights"] == [[10,15]]
    assert not client.get("/sessions", headers=headers).json()
    assert client.post("/analyze", headers=headers, json=body).json()["status"] == "review"
    upload = client.post("/analyze-upload", headers=headers, files={"file": ("draft.txt", b"F**k this.")})
    assert upload.json()["report"]["status"] == "review"
    summary = client.get("/reports/summary?role=admin", headers=headers).json()
    assert sum(summary["trend"]) == 2 and len(summary["trendDates"]) == len(summary["trend"])
    assert "Review Hr Ethics Policy" in [item["label"] for item in summary["actionPlan"]]
    assert "moron" not in client.get("/sessions", headers=headers).text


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
    assert all("legacyterm" not in r.text for r in store.retrieve("legacyterm"))
    assert all(r.policy != "Test" for r in store.retrieve("Privateword", department="Sales"))
    assert len(store.retrieve("Privateword", department="HR")) > 1
    target = next(r for r in service.list_policy_versions() if r.policy == "Test")
    assert service.toggle_policy(target.id, False).version == 2
    assert all(r.policy != "Test" for r in ComplianceService(path).policy_store.retrieve("Privateword"))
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


def test_extension_is_scoped_and_revocable(monkeypatch, pair_device):
    import time
    monkeypatch.setattr(main, "verify_token", lambda uid: {"uid":uid, "exp":time.time()+3600})
    headers = {"Authorization": "Bearer user"}
    token = client.post("/extension/connect", headers=headers).json()["token"]
    extension, signed = pair_device(client, token)
    assert client.get("/policies", headers=extension).status_code == 403
    assert client.post("/analyze", **signed({"text":"Password: fake"})).json()["status"] == "blocked"
    client.delete("/extension/connect", headers=headers)
    assert client.post("/analyze", **signed({"text":"Test"})).status_code == 401


def test_groq_wire_contract_offline(monkeypatch):
    import httpx
    import json

    monkeypatch.setenv("ENABLE_LLM_ANALYSIS", "true")
    monkeypatch.setenv("GROQ_API_KEY", "offline-value")
    store = PolicyStore()
    values = store.add_policy_text("Confidential plans are restricted.", "Planning rules")
    draft = "I will post the confidential plans."
    def fake_post(url, **kwargs):
        assert url.startswith("https://api.groq.com/")
        body = json.loads(kwargs["json"]["messages"][1]["content"])
        assert body["draft"] == draft
        assert body["clauses"][0]["id"] == values[0].id
        result = {"violations": [{"quote": draft, "reference_id": values[0].id,
                                  "explanation": "Restricted content.", "rewrite": "I will ask for clearance."}]}
        return httpx.Response(200, request=httpx.Request("POST", url),
                              json={"choices": [{"message": {"content": json.dumps(result)}}]})
    monkeypatch.setattr(analyzer.httpx, "post", fake_post)
    result = analyzer.analyze_text(draft, store)
    assert result.violations[0].policyName == "Planning rules"
    assert result.violations[0].quote == draft
    assert not analyzer.analyze_text(draft, store, preview=True).violations
    assert analyzer.analyze_text("My password is synthetic.", store).status == "blocked"


def test_supported_formats():
    from backend.app.parser import extract_text_from_bytes
    from io import BytesIO
    from docx import Document
    from pypdf import PdfWriter
    from pypdf.generic import DictionaryObject, NameObject, DecodedStreamObject
    doc = Document()
    doc.add_paragraph("Policy One")
    doc.add_table(rows=1, cols=1).cell(0, 0).text = "Restricted terms"
    data = BytesIO()
    doc.save(data)
    assert "Restricted terms" in extract_text_from_bytes(data.getvalue(), "rules.docx")
    assert "Example" in extract_text_from_bytes(b"<b>Example</b>", "rules.html")
    assert "Example" in extract_text_from_bytes(b"Subject: Example\r\n\r\nTest", "mail.eml")
    writer = PdfWriter()
    page = writer.add_blank_page(width=612, height=792)
    font = DictionaryObject({NameObject("/Type"): NameObject("/Font"),
                             NameObject("/Subtype"): NameObject("/Type1"),
                             NameObject("/BaseFont"): NameObject("/Helvetica")})
    page[NameObject("/Resources")] = DictionaryObject({
        NameObject("/Font"): DictionaryObject({NameObject("/F1"): font})})
    stream = DecodedStreamObject()
    stream.set_data(b"BT /F1 12 Tf 50 500 Td (Policy sample) Tj ET")
    page[NameObject("/Contents")] = stream
    pdf = BytesIO()
    writer.write(pdf)
    assert "Policy sample" in extract_text_from_bytes(pdf.getvalue(), "rules.pdf")


def test_dense_retrieval_when_configured():
    import os
    if not os.getenv("EMBEDDING_MODEL_DIR"):
        pytest.skip("Set EMBEDDING_MODEL_DIR to run the MiniLM integration check")
    store = PolicyStore()
    store.load_seed_policies()
    assert store.dense.shape == (store.chunk_count, 384)
    matches = store.retrieve("Email passwords to the contractor")
    assert matches[0].section.startswith("Policy 3.1")

OBSERVATION = "you seeing this idiot doing whatever the hell he wants"
SUGGESTION = "Have you noticed that he is doing whatever he wants?"


@pytest.mark.parametrize(("original", "expected"), [
    (OBSERVATION, SUGGESTION),
    ("Are you seeing this idiot doing whatever the hell she wants?",
     "Have you noticed that she is doing whatever she wants?"),
    ("you seeing these idiots doing whatever the hell they want",
     "Have you noticed that they are doing whatever they want?"),
    ("Did you see that asshole ignoring our deadline again?",
     "Did you notice that person ignoring our deadline again?"),
    ("This idiot keeps changing the schedule without telling us.",
     "I’m concerned that this person keeps changing the schedule without telling us."),
    ("Why the hell is this moron ignoring my emails?", "Why is this person ignoring my emails?"),
    ("This idiot didn't send the fucking report to Maya by 5 PM",
     "I’m concerned that this person didn't send the report to Maya by 5 PM."),
    ("I am sick of this idiot messing up the damn report",
     "I’m concerned about this person messing up the report."),
    ("Stop being a fucking idiot and send the report before noon", "Please send the report before noon."),
    ("How the hell do we fix this shit?", "How do we fix this issue?"),
    ("You are an idiot for sending the wrong file", "I have concerns about sending the wrong file."),
    ("Don't let that idiot access my account", "Don't let that person access my account."),
    ("Could you tell this idiot to stop changing the agenda?",
     "Could you please ask this person to stop changing the agenda?"),
    ("You're not an idiot.", "I respect your judgment."),
    ("That idiot didn't review invoice 8472.", "I’m concerned that the person didn't review invoice 8472."),
    ("She is a fucking idiot who never listens.", "I’m concerned that she never listens."),
    ("Who the hell approved this crap?", "Who approved this material?"),
    ("What the fuck is wrong with you?", "Could you explain your reasoning?"),
    ("Alex is an idiot.", "I have concerns about Alex’s approach."),
])
def test_sentence_rewrites(original, expected):
    assert analyzer.rewrite_text_for_compliance(original) == expected
    assert not analyzer.has_foul_language(expected)
    assert analyzer.rewrite_text_for_compliance(expected) == expected


def test_preserve_message_and_highlights_across_channels(monkeypatch, pair_device):
    import time
    monkeypatch.setattr(main, "verify_token", lambda uid: {"uid": uid, "exp":time.time()+3600})
    owner = {"Authorization":"Bearer tone-test"}
    token = client.post("/extension/connect", headers=owner).json()["token"]
    _, signed = pair_device(client, token)
    draft = "Hi Maya,\n\n" + OBSERVATION + "\nPlease confirm by Friday."
    data = {"text":draft}
    standalone = client.post("/rewrite", headers=owner, json=data).json()["rewrite"]
    assert standalone == draft.replace(OBSERVATION, SUGGESTION)
    for report in [
        client.post("/analyze", headers=owner, json=data).json(),
        client.post("/analyze", headers=owner, json=dict(data, preview=True)).json(),
        client.post("/analyze", **signed(data)).json(),
        client.post("/analyze-upload", headers=owner, files={"file":("draft.txt",draft.encode())}).json()["report"],
    ]:
        assert report["status"] == "review"
        finding, = report["violations"]
        assert finding["quote"] == OBSERVATION and finding["rewrite"] == SUGGESTION
        assert [OBSERVATION[a:b] for a,b in finding["highlights"]] == ["idiot", "the hell"]
        assert draft.replace(finding["quote"], finding["rewrite"]) == standalone
    assert not client.post("/analyze", headers=owner, json={"text":standalone}).json()["violations"]


def test_pdf_and_inline_salutations():
    from backend.app.parser import pdf_page_text
    draft = f"Hi Maya,\n{OBSERVATION}\nPlease reply by Thursday."
    parsed = pdf_page_text(draft)
    assert analyzer.rewrite_text_for_compliance(parsed).splitlines() == [
        "Hi Maya,", "", SUGGESTION, "Please reply by Thursday."]
    assert analyzer.rewrite_text_for_compliance("Hi Maya, " + OBSERVATION) == (
        "Hi Maya, have you noticed that he is doing whatever he wants?")


@pytest.mark.parametrize("original,expected", [
    ("let's see what this idiot friend of yours is up to these days",
     "Let’s see what your friend has been up to lately."),
    ("Could you ask that idiot project manager to review the schedule?",
     "Could you please ask that project manager to review the schedule?"),
    ("I emailed the idiot supplier yesterday", "I emailed the supplier yesterday."),
    ("I emailed that idiot acquaintance of hers yesterday", "I emailed her acquaintance yesterday."),
    ("Those idiots missed the deadline.", "I’m concerned that those people missed the deadline."),
])
def test_attributive_and_subject_roles(original, expected):
    assert analyzer.rewrite_text_for_compliance(original) == expected
