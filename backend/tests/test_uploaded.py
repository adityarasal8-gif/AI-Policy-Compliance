import pytest

from backend.app.analyzer import analyze_text
from backend.app.parser import pdf_page_text
from backend.app.policy_store import PolicyStore


def scan(store, draft, department="Finance"):
    return analyze_text(draft, store, department=department, preview=True)


@pytest.mark.parametrize("clause,draft", [
    ("Kickbacks are prohibited.", "Give the agent a kickback."),
    ("We do not tolerate retaliation.", "Fire the whistleblower."),
    ("Gift cards are never allowed.", "Send the client a gift card."),
    ("Price fixing is forbidden.", "Coordinate prices with our rivals."),
    ("We may not discriminate in hiring.", "Only hire men."),
])
def test_restriction_requires_active_evidence(clause, draft):
    store = PolicyStore()
    store.add_policy_text("Index\f" + clause, "Handbook", department="Finance")
    result = scan(store, draft)
    finding, = result.violations
    assert finding.severity == "high" and finding.policySection == "Page 2"
    assert finding.ruleText == clause and finding.quote == draft
    assert not scan(store, finding.rewrite).violations
    assert not scan(store, "We refuse to " + draft.lower()).violations
    assert not scan(store, draft, "Sales").references
    store.add_policy_text("Appendix on " + draft.lower(), "Handbook", version=2)
    assert not scan(store, draft).violations


def test_separate_safety_and_uploaded_checks():
    store = PolicyStore()
    store.add_policy_text("Delivery by Friday. Kickbacks are prohibited.", "Supplier terms")
    assert not scan(store, "We guarantee delivery by Friday.").violations
    risks = scan(store, "Damn. Password = example.").violations
    assert len(risks) == 2 and all(v.policyName == "Built-in check" for v in risks)
    assert scan(store, "We declined, but give the agent a kickback.").violations


def test_large_library_and_late_finding():
    store = PolicyStore()
    text = ("Routine travel and budget summary. " * 7000) + "\fNever publish the Tawny Finch designs."
    store.add_policy_text(text, "Design policy")
    assert store.chunk_count > 300
    draft = "Meeting minutes. " * 4600 + "Publish the Tawny Finch designs."
    result = scan(store, draft)
    finding, = result.violations
    assert finding.policySection == "Page 2" and finding.quote == "Publish the Tawny Finch designs."
    assert finding.citation in result.references


def test_pdf_lines():
    assert pdf_page_text("Do not require juvenile workers to work \novertime.\nNext item") == (
        "Do not require juvenile workers to work overtime.\nNext item")
    assert pdf_page_text("agree-\nments") == "agreements"


@pytest.mark.parametrize("clause,proposal,control", [
    ("Kickbacks are forbidden.", "A kickback will be paid.", "They asked for a kickback."),
    ("Price fixing is prohibited.", "Invite the rival to fix prices.", "Discuss competitor prices."),
    ("Gift cards are prohibited.", "Offer a gift card.", "Send a reminder that we cannot accept gift cards."),
    ("Wage deductions must not be used for discipline.", "As punishment, dock his pay.", "Pay wages on time."),
])
def test_proposals_vs_descriptions(clause, proposal, control):
    store = PolicyStore()
    store.add_policy_text(clause, "Business conduct")
    assert scan(store, proposal).violations
    assert not scan(store, control).violations
