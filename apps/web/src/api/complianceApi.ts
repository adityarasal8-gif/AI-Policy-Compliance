import {
  type AuditEvent,
  type ComplianceReport,
  type Employee,
  type HealthResponse,
  type PolicyComparison,
  type PolicyReference,
  type ReportSummary,
  type RewriteResponse,
  type SavedSession
} from "@complylens/shared";
import { firebaseServices } from "../auth/firebase";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || (import.meta.env.PROD ? "https://complylens-ai-api.onrender.com" : "http://127.0.0.1:8000");

export type Membership = {
  role: "admin" | "employee";
  workspaceName: string;
  workspaceId: string;
  department: string;
  threshold: number;
  policyChunks: number;
  modelEnabled: boolean;
  temporary: boolean;
  storage?: "firestore" | "sqlite";
};

export const membership = () => requestJson<Membership>("/me");
export async function connectGmail() {
  await firebaseServices?.auth.currentUser?.getIdToken(true);
  return requestJson<{token:string; expiresIn:number}>("/extension/connect", { method:"POST", body:"{}" });
}
export const gmailStatus = () => requestJson<{state: "connected" | "pairing" | "disconnected"; expiresAt?: number}>("/extension/connect");
export const disconnectGmail = () => requestJson("/extension/connect", {method:"DELETE"});

async function getAuthHeaders(headers?: HeadersInit) {
  const nextHeaders = new Headers(headers);
  if (firebaseServices) {
    await firebaseServices.auth.authStateReady();
  }
  const token = await firebaseServices?.auth.currentUser?.getIdToken();

  const uid = firebaseServices?.auth.currentUser?.uid;
  const workspace = uid && sessionStorage.getItem("workspace-" + uid);
  if (workspace) nextHeaders.set("X-Workspace-Id", workspace);
  if (token) {
    nextHeaders.set("Authorization", `Bearer ${token}`);
  }

  return nextHeaders;
}

async function requestJson<T>(path: string, init: RequestInit = {}) {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    signal: AbortSignal.timeout(95000),
    redirect: "error",
    ...init,
    headers: await getAuthHeaders(init.headers)
  });

  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(typeof body?.detail === "string" ? body.detail : "Service unavailable. Please retry.");
  }

  return (await response.json()) as T;
}

export async function analyzeDocument(input: {
  text: string;
  preview?: boolean;
  documentName: string;
  threshold: number;
  department?: string;
  team?: string;
}) {
  return requestJson<ComplianceReport>("/analyze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input)
  });
}

export async function getHealth() {
  return requestJson<HealthResponse>("/health");
}

export async function rewriteComplianceText(input: {
  text: string;
  policyContext?: string;
  violationId?: string;
}) {
  return requestJson<RewriteResponse>("/rewrite", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input)
  });
}

export async function analyzeUploadedDocument(file: File, threshold: number, department = "General", team = "Workspace") {
  const body = new FormData();
  body.append("file", file);
  body.append("threshold", String(threshold));
  body.append("department", department);
  body.append("team", team);
  return requestJson<{ text: string; report: ComplianceReport }>("/analyze-upload", { method: "POST", body });
}

export async function uploadPolicyDocument(file: File, department = "All") {
  const body = new FormData();
  body.append("file", file);
  body.append("department", department);
  body.append("policy_name", file.name.replace(/\.(pdf|doc|docx|eml|html|htm|md|rtf|txt)$/i, ""));
  return requestJson<{ uploaded: boolean; chunks: number }>("/upload-policy", { method: "POST", body });
}

export async function saveCompanySettings(payload: {
  organizationId: string;
  organizationName: string;
  threshold: number;
  activePolicySet: string;
}) {
  return requestJson("/settings/company", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
}

export async function listEmployees() {
  return requestJson<Employee[]>("/employees");
}

export async function inviteEmployee(payload: {
  email: string;
  name: string;
  department: string;
  role: "employee" | "admin";
  sendEmail?: boolean;
}) {
  return requestJson<Employee>("/employees", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
}

export async function updateEmployeeStatus(employeeId: string, status: Employee["status"]) {
  return requestJson<Employee>(`/employees/${employeeId}/status?status=${encodeURIComponent(status)}`, { method: "PATCH" });
}

export async function listSavedSessions(department = "All") {
  return requestJson<SavedSession[]>(`/sessions?department=${encodeURIComponent(department)}`);
}

export async function listAuditEvents(department = "All") {
  return requestJson<AuditEvent[]>(`/audit-events?department=${encodeURIComponent(department)}`);
}

export async function markAuditEventReviewed(eventId: string) {
  return requestJson<AuditEvent>(`/audit-events/${eventId}/reviewed`, { method: "PATCH" });
}

export async function listPolicyVersions() {
  return requestJson<PolicyReference[]>("/policies");
}

export async function comparePolicyVersions(policy: string) {
  return requestJson<PolicyComparison>(`/policies/compare?policy=${encodeURIComponent(policy)}`);
}

export async function viewPolicyFile(policy: string) {
  return requestJson<any>(`/policies/view?policy=${encodeURIComponent(policy)}`);
}

export function getPolicyFileUrl(policy: string, version?: number) {
  const params = new URLSearchParams({ policy });
  if (version) params.set("version", String(version));
  return `${API_BASE_URL}/policies/file?${params.toString()}`;
}

export async function getReportSummary(role: "admin" | "employee", department = "All") {
  return requestJson<ReportSummary>(`/reports/summary?role=${encodeURIComponent(role)}&department=${encodeURIComponent(department)}`);
}

export async function togglePolicyReference(referenceId: string, enabled: boolean) {
  return requestJson<PolicyReference>(`/policies/${referenceId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ enabled })
  });
}

export async function deletePolicyDocument(policy: string) {
  return requestJson<{ deleted: boolean; policy: string }>(`/policies/${encodeURIComponent(policy)}`, { method: "DELETE" });
}

export const requestEdit = async (text:string) => (await requestJson<RewriteResponse>("/rewrite/semantic", {
  method:"POST", headers:{"Content-Type":"application/json"}, signal:AbortSignal.timeout(12000),
  body:JSON.stringify({text, consent:true})
})).rewrite;
