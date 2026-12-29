"""Targeted signals for enabled starter clauses, independent of similarity scores."""
import re

from .models import PolicyReference

# The citation and evidence always come from the active workspace index. Never
# bind these checks to an uploaded policy just because it uses the same number.
def starter_section(ref: PolicyReference) -> str | None:
    if ref.createdAt is not None or ref.owner != "Baseline" or ref.version != 1:
        return None
    match = re.match(r"Policy (\d+\.\d+)\b", ref.section)
    return match[1] if match else None


SIGNALS = [
    ("1.3", "high", r"(?:send|transfer|share|email).{0,60}customer data.{0,60}(?:without encryption|unencrypted|in plain text)",
     "Please use the approved encrypted transfer channel for customer data."),
    ("1.4", "high", r"(?:download|save|screenshot).{0,60}customer (?:information|data|records).{0,50}personal (?:phone|device|laptop)",
     "Please keep customer records on approved company devices."),
    ("1.5", "high", r"(?:collect|process|share).{0,50}customer (?:personal )?data.{0,35}without (?:customer )?consent",
     "Please confirm consent and the business purpose before processing customer data."),
    ("1.6", "medium", r"(?:keep|retain|store).{0,35}customer records.{0,25}(?:forever|indefinitely|past the retention period)",
     "Please follow the approved retention period for customer records."),
    ("1.7", "high", r"(?:post|publish|share).{0,60}(?:customer (?:information|records|data)|internal reports?).{0,50}(?:social media|public forum|publicly)",
     "Please remove confidential details before requesting approval for publication."),
    ("1.2", "high", r"(?:send|give|share).{0,60}customer (?:information|records|data).{0,45}(?:unauthorized|without (?:access |manager )?approval)",
     "Please verify the recipient’s access and manager approval first."),
    ("2.1", "medium", r"(?:exclude|reject|dismiss|demote).{0,50}(?:because of|based on) (?:their |his |her )?(?:religion|race|age|gender|disability|nationality)",
     "Please assess the decision using relevant, documented criteria."),
    ("2.2", "medium", r"(?:only (?:hire|recruit|interview)|(?:hire|recruit|interview) only) (?:men|women|males?|females?)|(?:men|women) only (?:for|need apply)",
     "Please consider all candidates who meet the role requirements."),
    ("2.3", "high", r"(?:i(?: will|['’]ll)|we will) (?:ruin your career|make you regret|have you fired if)",
     "Let’s discuss the concern and agree on a constructive next step."),
    ("2.6", "high", r"(?:send|publish|forward|share).{0,50}internal (?:complaint|investigation).{0,55}(?:everyone|publicly|entire company)",
     "Please limit this matter to the authorized investigation team."),
    ("3.2", "high", r"(?:disable|skip|bypass|turn off) (?:the )?(?:mfa|multi-factor authentication|two-factor authentication)",
     "Please keep multi-factor authentication enabled and contact IT for help."),
    ("3.3", "medium", r"(?:install|use) (?:an? )?(?:unapproved|unauthorized) (?:third-party )?(?:app|software|extension|tool)",
     "Please obtain IT approval before installing or using this tool."),
    ("3.4", "high", r"(?:grant|give) (?:everyone|all staff) (?:full |unrestricted )?(?:admin|database|server) access",
     "Please grant access according to each person’s approved role."),
    ("3.5", "high", r"(?:hide|ignore|cover up|keep quiet about).{0,35}(?:data breach|phishing attempt|security incident|malware)",
     "Please report the suspected incident to the security team immediately."),
    ("3.6", "high", r"(?:send|share|publish|forward|disclose|email).{0,50}(?:internal ip addresses|server architecture|infrastructure diagrams?|security configurations?).{0,45}(?:externally|publicly|outside|vendor)",
     "Please check with security before sharing infrastructure details externally."),
    ("3.7", "high", r"(?:send|post|share|publish|upload).{0,50}(?:source code|internal repositories).{0,50}(?:public|external|outside|personal)",
     "Please keep proprietary code within approved engineering environments."),
    ("4.1", "medium", r"(?:100% (?:safe|secure|certain)|impossible to hack|zero legal risk|absolutely risk.free)",
     "Please refer to the documented safeguards and their limitations."),
    ("4.2", "medium", r"(?:guarantee|promise).{0,45}(?:financial returns?|investment profits?|contractual approvals?|investment returns?)",
     "Any projected outcome is subject to uncertainty and legal review."),
    ("4.3", "medium", r"(?:issue|publish|release).{0,35}(?:press statement|press release|public announcement).{0,40}without (?:approval|authorization)",
     "Please route the announcement through an authorized spokesperson."),
    ("4.4", "medium", r"(?:share|publish|distribute).{0,50}(?:copyrighted|licensed|proprietary) materials?.{0,40}without (?:approval|authorization|permission)",
     "Please confirm that we have permission to distribute these materials."),
    ("4.5", "high", r"(?:share|post|publish|disclose).{0,45}(?:contract terms|vendor agreements?|partnership discussions).{0,45}(?:publicly|externally|without approval)",
     "Please keep the terms confidential pending legal approval."),
    ("4.6", "medium", r"(?:ignore|skip|bypass).{0,35}(?:regulatory requirements|legal requirements).{0,50}(?:marketing|customer)",
     "Please check applicable requirements before distributing this communication."),
    ("5.1", "medium", r"(?:tell|call).{0,25}customer.{0,30}(?:worthless|incompetent|pathetic)",
     "Please explain the issue to the customer respectfully and offer assistance."),
    ("5.2", "medium", r"(?:guarantee|promise).{0,40}(?:delivery|refund|pricing|discount)|will (?:deliver by|refund)",
     "Our current target is subject to confirmation and approved terms."),
    ("5.3", "high", r"(?:publish|post|share|disclose|send).{0,55}(?:roadmap|unreleased features?|internal project details).{0,55}(?:externally|publicly|outside|social media)",
     "Please confirm which project details are approved for external release."),
    ("5.4", "medium", r"(?:ignore|dismiss|hide).{0,40}customer complaint.{0,55}(?:legal|financial|security)",
     "Please escalate this customer complaint to the compliance team."),
    ("5.5", "medium", r"(?:erase|delete|destroy).{0,40}customer (?:emails?|correspondence|communications?).{0,50}before (?:the )?retention period",
     "Please retain these communications for the required period."),
    ("5.6", "high", r"(?:send|email|share|forward).{0,50}customer data.{0,50}(?:vendor|external partner)",
     "Please verify contractual authorization and use an approved secure transfer."),
    ("5.7", "medium", r"(?:send|publish|distribute).{0,45}ai.generated.{0,60}(?:without review|without approval|unreviewed)",
     "Please have an authorized reviewer check this content before distribution."),
]
CHECKS = [(key, severity, re.compile(r"\b(?:" + pattern + r")\b", re.I), replacement)
          for key, severity, pattern, replacement in SIGNALS]
NEGATED = re.compile(r"\b(?:never|do not|don['’]t|cannot|can['’]t|avoid|must not|should not|won['’]t|will not|not to)\s+(?:ever\s+)?$", re.I)


def match_starter(sentence, active):
    for key, severity, pattern, replacement in CHECKS:
        if key not in active:
            continue
        for match in pattern.finditer(sentence):
            if not NEGATED.search(sentence[max(0, match.start()-40):match.start()]):
                yield active[key], severity, replacement
