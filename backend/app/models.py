from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field


Severity = Literal["low", "medium", "high", "critical"]


class PolicyReference(BaseModel):
    id: str
    policy: str
    section: str
    owner: str
    department: str = "All"
    text: str
    score: float = 0
    enabled: bool = True
    version: int = 1
    createdAt: str | None = None


class Violation(BaseModel):
    id: str
    severity: Severity
    confidence: float = Field(ge=0, le=1)
    quote: str
    # UTF-16 ranges within quote. The full quote remains the rewrite target.
    highlights: list[tuple[int, int]] = Field(default_factory=list)
    policyName: str
    policySection: str
    violatedPolicy: str | None = Field(default=None, description="Exact company policy document and section or clause that was violated.")
    ruleText: str
    explanation: str
    rewrite: str
    citation: PolicyReference
    status: Literal["open", "dismissed", "safe", "resolved"] = "open"


class ComplianceReport(BaseModel):
    id: str
    score: int = Field(ge=0, le=100)
    cleanSections: int
    flaggedSections: int
    status: Literal["ready", "review", "blocked"]
    summary: str
    source: Literal["backend"]
    violations: list[Violation]
    references: list[PolicyReference]


class AnalyzeRequest(BaseModel):
    text: str = Field(max_length=80000)
    preview: bool = False
    documentName: str | None = Field(default=None, max_length=255)
    organizationId: str = "demo-org"
    threshold: float = Field(default=0.62, ge=0, le=1)
    department: str = Field(default="General", max_length=60)
    team: str = Field(default="Workspace", max_length=80)


class RewriteRequest(BaseModel):
    text: str = Field(max_length=10000)
    violationId: str | None = None
    policyContext: str | None = Field(default=None, max_length=3000)


class RewriteResponse(BaseModel):
    rewrite: str


class CompanySettings(BaseModel):
    organizationId: str = "demo-org"
    organizationName: str = Field(default="My workspace", min_length=1, max_length=100)
    threshold: float = Field(default=0.62, ge=0, le=1)
    activePolicySet: str = Field(default="seeded-enterprise-policy", max_length=80)


class HealthResponse(BaseModel):
    ok: bool
    service: str
    policy_chunks: int
    retrieval: str = "tfidf"


class EmployeeInvite(BaseModel):
    email: str = Field(max_length=254, pattern=r"^[^\s@]+@[^\s@]+\.[^\s@]+$")
    name: str = Field(default="New employee", max_length=100)
    department: str = Field(default="General", max_length=60)
    role: Literal["employee", "admin"] = "employee"
    status: Literal["invited", "active", "disabled"] = "invited"
    sendEmail: bool = True


class Employee(EmployeeInvite):
    id: str
    invitedAt: str
    inviteLink: str | None = None
    temporaryPassword: str | None = None
    emailStatus: Literal["sent", "dev_logged", "failed"] = "dev_logged"


class SavedSession(BaseModel):
    id: str
    employeeId: str | None = None
    documentName: str
    department: str = Field(default="General", max_length=60)
    team: str = Field(default="Workspace", max_length=80)
    score: int
    flaggedSections: int
    status: str
    createdAt: str
    report: ComplianceReport


class AuditEvent(BaseModel):
    id: str
    employeeId: str | None = None
    title: str
    detail: str
    owner: str = "Compliance"
    status: Literal["open", "reviewed"] = "open"
    time: str
    department: str = Field(default="General", max_length=60)
    eventType: Literal["scan", "rewrite", "policy", "extension", "user"] = "scan"


class PolicyToggle(BaseModel):
    enabled: bool


class ReportMetric(BaseModel):
    label: str
    value: int
    suffix: str = ""
    delta: str = ""
    tone: Literal["success", "warning", "danger", "neutral"] = "neutral"


class ReportBar(BaseModel):
    label: str
    value: int
    tone: Literal["success", "warning", "danger", "neutral"] = "neutral"


class ReportInsight(BaseModel):
    title: str
    detail: str
    value: str
    tone: Literal["success", "warning", "danger", "neutral"] = "neutral"


class ReportAction(BaseModel):
    label: str
    owner: str
    priority: Literal["low", "medium", "high", "critical"] = "medium"
    detail: str


class ReportSummary(BaseModel):
    role: Literal["admin", "employee"]
    generatedAt: str
    metrics: list[ReportMetric]
    departmentRisk: list[ReportBar]
    policyViolations: list[ReportBar]
    trend: list[int]
    trendDates: list[str] = []
    recentSessions: list[SavedSession]
    auditEvents: list[AuditEvent]
    executiveInsights: list[ReportInsight] = []
    actionPlan: list[ReportAction] = []
    evidenceExports: list[ReportInsight] = []


class PolicyComparison(BaseModel):
    policy: str
    latestVersion: int
    previousVersion: int | None = None
    addedTerms: list[str]
    removedTerms: list[str]
    latestText: str
    previousText: str | None = None
