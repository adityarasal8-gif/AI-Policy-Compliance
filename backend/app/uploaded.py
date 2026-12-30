"""Local English screening. A draft pattern alone can never activate a policy check."""
from dataclasses import dataclass
import re

from .models import PolicyReference


@dataclass(frozen=True)
class Check:
    evidence: str
    proposal: str
    reason: str
    rewrite: str


BAN = r"(?:must not|shall not|never|do not|cannot|may not|prohibited from)"
DENIED = r"(?:strictly prohibited|prohibited|not permissible|not permitted|forbidden|never allowed)"
PAY = r"(?:give|pay|offer|send|provide|accept|receive|arrange|make|approve|promise)"
CHECKS = (
    Check(rf"kickbacks? (?:are |is ){DENIED}|{BAN} [^.]*?kickbacks?",
          rf"{PAY}\b.{{0,64}}\bkickbacks?|kickbacks? (?:will|shall|should|must|can|could|would) be (?:paid|given|offered|provided)",
          "A personal payment tied to a business decision may be a kickback.",
          "Please evaluate the contract on its merits and decline any personal payment."),
    Check(rf"{BAN} [^.]{{0,48}}\bbribes?|bribes? (?:are |is ){DENIED}",
          rf"{PAY}\b.{{0,75}}\b(?:bribes?|(?:cash|money|bonus|gift|commission)\b.{{0,48}}(?:in (?:return|exchange) for|to (?:win|secure|obtain)))",
          "Offering something of value to influence an award may constitute bribery.",
          "Please submit the bid through the formal process and exclude personal incentives."),
    Check(rf"facilitat(?:ion|ing) payments?.{{0,430}}?payments? (?:are |is ){DENIED}|{BAN} [^.]*?facilitat(?:ing|ion) payments?",
          rf"{PAY}\b.{{0,90}}(?:facilitat(?:ing|ion) (?:payment|fee)|(?:unofficial|under.the.table|off.the.books|grease) (?:fee|payment|money|tip))",
          "An unofficial payment to speed up a routine service may breach the restriction on facilitation payments.",
          "Please request expedited processing through the official channel and verify any published fee before paying."),
    Check(rf"{BAN} (?:tolerate [^.]{{0,95}})?discriminat(?:e|ion)|discrimination is {DENIED}",
          r"(?:only (?:hire|recruit|consider|interview)|(?:hire|recruit|interview) only) (?:young |male |female )?(?:men|women|males?|females?)|"
          r"(?:exclude|reject|screen out|turn down|skip|refuse to hire|rule out)\b.{0,65}(?:over \d{2}|older than \d{2}|pregnan\w*|disabled|disability|women|men|religion|ethnicity|gender)",
          "This selection criterion may discriminate against applicants.",
          "Please evaluate every applicant against the same job-related skills and experience criteria."),
    Check(rf"{BAN} (?:tolerate [^.]{{0,130}})?retaliat|retaliation is (?:not tolerated|{DENIED})",
          r"(?:fire|dismiss|demote|punish|terminate|suspend|blacklist|cut the hours of)\b.{0,100}\b(?:whistle.?blower|report(?:ing|ed)|complain(?:ed|t)|rais(?:ed|ing) a concern)",
          "Linking an adverse employment decision to a report raises a retaliation risk.",
          "Please protect the person who raised the concern and refer the complaint for an independent review."),
    Check(rf"{BAN} [^.]{{0,38}}(?:juvenile workers|minors|workers under 18)[^.]{{0,70}}(?:overtime|night)",
          r"(?:require|schedule|assign|make|put|ask|have)\b.{0,65}(?:1[0-7][ -]year[ -]olds?|minors?|juvenile workers|under[ -]18)\b.{0,64}(?:night\w*|overnight|overtime)",
          "The proposed hours may violate restrictions on work by minors.",
          "Please schedule younger workers for regular daytime hours and assign extended shifts to eligible adults."),
    Check(rf"(?:wage|pay) deductions? {BAN} [^.]{{0,65}}disciplin|{BAN} deduct wages [^.]{{0,45}}punish",
          r"(?:punish\w*|disciplin\w*|penalt\w*)\b.{0,60}(?:dock|deduct|withhold|cut)\b.{0,36}\b(?:pay|salary|wages?)|"
          r"(?:dock|deduct|withhold|cut)\b.{0,50}\b(?:pay|salary|wages?)\b.{0,64}(?:punish|disciplin|penalt|late|misconduct)",
          "The proposed deduction uses pay as a disciplinary measure.",
          "Please pay the wages owed and address the conduct through the regular performance process."),
    Check(rf"{BAN} (?:buy|sell|trade)[^.]{{0,80}}(?:stock|securities|shares)[^.]{{0,115}}(?:not been publicly|non.public|unpublished|inside information)",
          r"(?:buy|sell|trade|dump|purchase)\b.{0,50}\b(?:stock|securities|shares)\b.{0,85}(?:before .{0,30}(?:earnings|announcement|public)|unpublished|non.public|inside information)",
          "Trading ahead of a material public disclosure may breach the trading restriction.",
          "Please postpone trading until the information is public and compliance has confirmed trading is permitted."),
    Check(rf"gift cards?[^.]{{0,32}}{DENIED}|{BAN} (?:give|accept|send)[^.]{{0,34}}gift cards?",
          rf"{PAY}\b(?!(?:.{{0,62}}\b(?:cannot|never|not|refuse to|decline|reject|instead of)\b)).{{0,75}}gift cards?",
          "A gift card may count as a prohibited cash equivalent.",
          "Please send the recipient a written note of appreciation."),
    Check(rf"{BAN} [^.]{{0,65}}agreements? with competitors[^.]{{0,55}}prices|price.fixing is {DENIED}",
          r"(?:agree|fix|coordinate|align|set|discuss)\b.{0,55}(?:pric(?:es?|ing)|rates?)\b.{0,62}(?:competitors?|rivals?)|"
          r"(?:agree|coordinate|align|discuss)\b.{0,42}\bwith\b.{0,24}(?:competitors?|rivals?)\b.{0,55}pric(?:es?|ing)|"
          r"(?:ask|tell|invite|get)\b.{0,25}(?:competitors?|rivals?) to (?:agree|fix|coordinate|align|set)\b.{0,38}pric(?:es?|ing)",
          "Coordinating prices with competing businesses creates a price-fixing risk.",
          "Please set prices independently using public market data and our own costs."),
)
PATTERNS = [(re.compile(c.evidence, re.I), re.compile(r"\b(?:" + c.proposal + ")", re.I), c) for c in CHECKS]
NEGATION = re.compile(
    r"\b(?:not|never|no one (?:may|should)|cannot|don['’]t|won['’]t|avoid|reject(?:ed)? the request|"
    r"refus(?:e|ed)|declin(?:e|ed)|prohibit(?:ed)?|against|prevent|investigate|report(?:ed)? (?:a request|an attempt))\b",
    re.I)
BREAK = re.compile(r"\b(?:but|however|instead|yet)\b|;", re.I)


def proposed(fragment: str, start: int) -> bool:
    return not NEGATION.search(BREAK.split(fragment[max(0, start-95):start])[-1])


def supported_checks(refs: list[PolicyReference]):
    # Resolve the source once per scan, independent of the retrieval top-k limit.
    clauses = [(" ".join(r.text.split()), r) for r in refs]
    for evidence, proposal, check in PATTERNS:
        for text, ref in clauses:
            if evidence.search(text):
                yield proposal, check, ref
                break
