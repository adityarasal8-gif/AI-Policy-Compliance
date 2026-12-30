from __future__ import annotations

import logging
import os
import hashlib
import re
import time
from threading import RLock
from weakref import WeakValueDictionary
from pathlib import Path
from typing import Any

from dotenv import load_dotenv

from fastapi import Depends, FastAPI, File, Form, HTTPException, Request, UploadFile, status
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
import cachecontrol
import requests
from google.auth.transport.requests import Request as GoogleRequest
from google.oauth2 import id_token

from .models import (
    AnalyzeRequest,
    CompanySettings,
    ComplianceReport,
    EmployeeInvite,
    HealthResponse,
    PolicyToggle,
    RewriteRequest,
    RewriteResponse,
)
from .analyzer import rewrite_text_for_compliance
from .parser import extract_text_from_bytes
from .services import ComplianceService
from .embeddings import encoder
from . import devices, semantic
from .durable import CloudWorkspace, Firestore, Conflict, StorageUnavailable
from pydantic import BaseModel, Field

logger = logging.getLogger("complylens")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

env_path = Path(__file__).resolve().parents[1] / ".env"
load_dotenv(env_path, override=False)

app = FastAPI(title="ComplyLens API", version="0.3.0")

PROJECT = os.getenv("FIREBASE_PROJECT_ID", "capgemini-buildathon")
cert_request = GoogleRequest(session=cachecontrol.CacheControl(requests.Session()))


def verify_token(token):
    claims = id_token.verify_firebase_token(token, cert_request, audience=PROJECT)
    if claims.get("iss") != f"https://securetoken.google.com/{PROJECT}" or not claims.get("sub"):
        raise ValueError("Invalid identity")
    return {**claims, "uid": claims["sub"]}


security = HTTPBearer(auto_error=False)

DATA = Path(os.getenv("COMPLYLENS_DATA", Path(__file__).resolve().parents[1] / "data" / "workspaces"))
services = WeakValueDictionary()
recent = {}
lock = RLock()
limits = {}
# Never silently use temporary disk in the hosted deployment.
cloud = Firestore(PROJECT) if os.getenv("RENDER") or os.getenv("COMPLYLENS_FIRESTORE_AUTH") else None
grants = cloud or devices.MemoryDevices()


@app.middleware("http")
async def limits_and_headers(request: Request, call_next):
    if request.method in ("POST", "PATCH", "PUT"):
        size = request.headers.get("content-length", "")
        if not size.isdecimal() or len(size) > 9 or int(size) > 5_300_000:
            return JSONResponse({"detail": "A known body size under 5.3 MB is required."}, 413)
    if request.method == "POST" and request.url.path in ("/analyze", "/rewrite/semantic", "/extension/disconnect"):
        request.state.body = await request.body()
    response = await call_next(request)
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    return response


def get_current_user(request: Request, cred: HTTPAuthorizationCredentials = Depends(security)):
    if not cred:
        raise HTTPException(401, "Sign in to access this workspace.")
    extension = cred.credentials.startswith("cld_")
    if cred.credentials.startswith("clx_"):
        raise HTTPException(403 if request.url.path != "/analyze" else 401, "Pair this code in the updated Gmail extension.")
    if extension:
        if request.method != "POST":
            raise HTTPException(403, "Scan access only.")
        claims, bound_workspace = devices.authenticate(
            grants, cred.credentials, request.url.path, request.headers.get("x-cl-time", ""),
            request.headers.get("x-cl-signature", ""), getattr(request.state, "body", b""))
    else:
        try:
            claims = verify_token(cred.credentials)
        except Exception:
            raise HTTPException(401, "Invalid or expired sign-in. Please sign in again.") from None
    uid = claims["uid"]
    personal = hashlib.sha256(uid.encode()).hexdigest()
    workspace = bound_workspace if extension else (request.headers.get("x-workspace-id") or personal)
    if not re.fullmatch("[a-f0-9]{64}", workspace):
        raise HTTPException(400, "Invalid workspace code.")
    with lock:
        minute = int(time.monotonic() / 60)
        if minute not in limits:
            limits.clear()
            limits[minute] = {}
        counters = limits[minute]
        counters[uid] = counters.get(uid, 0) + 1
        if counters[uid] > 100:
            raise HTTPException(429, "Please wait a minute before retrying.")
    if cloud:
        try:
            service = CloudWorkspace(cloud, workspace, create=workspace == personal)
            request.state.workspace = service  # Keep downloads alive through FileResponse.
        except PermissionError:
            raise HTTPException(403, "Workspace unavailable or invitation required.") from None
    else:
        with lock:
            service = services.get(workspace)
            if service is None:
                path = DATA / workspace / "state.sqlite3"
                if workspace != personal and not path.is_file():
                    raise HTTPException(403, "Workspace unavailable or invitation required.")
                service = ComplianceService(path)
                services[workspace] = service
                recent[workspace] = service
                if len(recent) > 6:
                    recent.pop(next(iter(recent)))
    role, employee_id, department = "admin", "owner-" + personal, "General"
    if workspace != personal:
        if not claims.get("email_verified"):
            raise HTTPException(403, "Verify your email before joining a company.")
        with service.lock:
            employee = service.storage.get_employee_by_email(claims.get("email", "").lower())
            if not employee or employee.status == "disabled":
                raise HTTPException(403, "Workspace unavailable or invitation required.")
            if employee.status == "invited":
                employee = service.update_employee_status(employee.id, "active")
            role, employee_id, department = employee.role, employee.id, employee.department
    return dict(uid=uid, db_role=role, db_id=employee_id, department=department,
                workspace=workspace, service=service, extension=extension, claims=claims)


def get_service(user: dict = Depends(get_current_user)) -> ComplianceService:
    return user["service"]


@app.get("/extension/connect")
def device_status(user: dict = Depends(get_current_user)):
    return devices.status(grants, user["uid"], user["workspace"])


@app.post("/extension/connect")
def connect_extension(user: dict = Depends(get_current_user)):
    return devices.issue(grants, user)


class PairRequest(BaseModel):
    code: str = Field(max_length=128)
    publicKey: str = Field(max_length=96)


@app.post("/extension/pair")
def pair_extension(payload: PairRequest):
    return devices.pair(grants, payload.code, payload.publicKey)


@app.delete("/extension/connect")
def disconnect_extension(user: dict = Depends(get_current_user)):
    devices.revoke(grants, user["uid"])
    return {"disconnected": True}


@app.post("/extension/disconnect")
def disconnect_device(request: Request, cred: HTTPAuthorizationCredentials = Depends(security)):
    if not cred:
        devices.deny()
    devices.authenticate(grants, cred.credentials, request.url.path,
                         request.headers.get("x-cl-time", ""), request.headers.get("x-cl-signature", ""),
                         request.state.body)
    return {"disconnected": True}


@app.get("/me")
def profile(user: dict = Depends(get_current_user)):
    service = user["service"]
    return {"role": user["db_role"], "department": user["department"], "workspaceId": user["workspace"],
            "workspaceName": service.settings.organizationName, "threshold": service.settings.threshold,
            "policyChunks": service.policy_chunk_count, "temporary": False, "storage": "firestore" if cloud else "sqlite",
            "modelEnabled": os.getenv("ENABLE_LLM_ANALYSIS", "").lower() == "true" and bool(os.getenv("GROQ_API_KEY"))}


def parse_upload(file, limit):
    data = file.file.read(5_000_001)
    if len(data) > 5_000_000:
        raise HTTPException(413, "File exceeds 5 MB.")
    try:
        text = extract_text_from_bytes(data, file.filename)
    except Exception:
        raise HTTPException(400, "Could not read file. Use a valid PDF, DOCX, HTML, EML, Markdown or UTF-8 text file.") from None
    if not text.strip():
        raise HTTPException(400, "File did not contain extractable text.")
    if len(text) > limit:
        raise HTTPException(413, f"Extracted text exceeds {limit} characters.")
    return data, text


def require_admin(user: dict = Depends(get_current_user)):
    if user.get("db_role") != "admin":
        raise HTTPException(status_code=403, detail="Admin access required")
    return user

app.add_middleware(
    CORSMiddleware,
    allow_origins=os.getenv("WEB_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173").split(","),
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["Authorization", "Content-Type", "X-Workspace-Id", "X-CL-Time", "X-CL-Signature"],
)


@app.exception_handler(StorageUnavailable)
async def storage_failure(request: Request, exc: StorageUnavailable):
    if isinstance(exc, Conflict):
        return JSONResponse(status_code=409, content={"detail": "Workspace changed. Refresh and retry."})
    logger.error("Storage operation unavailable")
    return JSONResponse(status_code=503, content={"detail": "Storage unavailable. Refresh to confirm changes before retrying."})


@app.exception_handler(HTTPException)
async def http_exception_handler(request: Request, exc: HTTPException) -> JSONResponse:
    logger.warning("HTTPException: %s %s", request.method, request.url.path)
    return JSONResponse(status_code=exc.status_code, content={"error": "http_error", "detail": str(exc.detail)})


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(request: Request, exc: RequestValidationError) -> JSONResponse:
    logger.warning("Validation error for request %s %s", request.method, request.url.path)
    return JSONResponse(
        status_code=422,
        content={"error": "validation_error", "detail": "Invalid request. Check field values and lengths."},
    )


@app.exception_handler(Exception)
async def generic_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    logger.error("Unhandled error for request %s %s", request.method, request.url.path)
    return JSONResponse(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        content={"error": "internal_error", "detail": "An unexpected error occurred."},
    )


@app.get("/health", response_model=HealthResponse)
def health():
    return HealthResponse(ok=True, service="complylens-api", policy_chunks=0,
                          retrieval="minilm+tfidf" if encoder() else "tfidf")


@app.exception_handler(ValueError)
async def bad_request(request, exc):
    return JSONResponse({"detail": "Check for duplicate invitations, invalid policies or library limits."}, 400)


@app.post("/settings/company", response_model=CompanySettings)
def update_company(payload: CompanySettings, user: dict = Depends(require_admin), service: ComplianceService = Depends(get_service)) -> CompanySettings:
    payload.organizationId = user["workspace"]
    settings = service.update_settings(payload)
    logger.info("updated company settings threshold=%s", payload.threshold)
    return settings


@app.post("/upload-policy")
def upload_policy(
    file: UploadFile = File(...),
    policy_name: str = Form("Uploaded Company Policy"),
    section: str = Form("Company policy"),
    owner: str = Form("Compliance"),
    department: str = Form("All"),
    user: dict = Depends(require_admin),
    service: ComplianceService = Depends(get_service),
) -> dict[str, Any]:
    raw_bytes, text = parse_upload(file, 250_000)
    if len(department) > 60 or len(owner) > 60:
        raise HTTPException(400, "Invalid department or owner.")
    policy_name = policy_name.strip()
    if not policy_name or "/" in policy_name or max(map(len, [policy_name, section, owner, department])) > 140:
        raise HTTPException(400, "Check policy name and metadata lengths.")

    references = service.upload_policy(
        text=text,
        policy_name=policy_name,
        section=section,
        owner=owner,
        department=department,
        raw_bytes=raw_bytes,
        original_filename=file.filename,
    )
    logger.info("uploaded policy chunks=%d", len(references))
    # Return only summary info to avoid exposing chunked references in the admin UI
    return {
        "uploaded": True,
        "chunks": len(references),
        "policy": policy_name,
        "version": max([r.version for r in references]) if references else 1,
    }


@app.get("/policies")
def policies(user: dict = Depends(require_admin), service: ComplianceService = Depends(get_service)):
    return service.list_policy_versions()


@app.delete("/policies/{policy}")
def delete_policy(policy: str, user: dict = Depends(require_admin), service: ComplianceService = Depends(get_service)):
    service.delete_policy(policy)
    return {"deleted": True, "policy": policy}


@app.get("/policies/compare")
def compare_policy(policy: str, user: dict = Depends(require_admin), service: ComplianceService = Depends(get_service)):
    try:
        return service.compare_policy_versions(policy)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.get("/policies/view")
def view_policy(policy: str, user: dict = Depends(require_admin), service: ComplianceService = Depends(get_service)):
    try:
        return service.get_policy_view(policy)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.get("/policies/file")
def policy_file(policy: str, version: int | None = None, user: dict = Depends(require_admin), service: ComplianceService = Depends(get_service)):
    try:
        file_path, filename, mime_type = service.get_policy_file(policy, version)
        return FileResponse(
            path=file_path,
            media_type=mime_type,
            filename=filename,
            content_disposition_type="attachment",
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.patch("/policies/{reference_id}")
def toggle_policy(reference_id: str, payload: PolicyToggle, user: dict = Depends(require_admin), service: ComplianceService = Depends(get_service)):
    try:
        return service.toggle_policy(reference_id, payload.enabled)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.get("/employees")
def employees(user: dict = Depends(require_admin), service: ComplianceService = Depends(get_service)):
    return service.list_employees()


@app.post("/employees")
def invite_employee(payload: EmployeeInvite, user: dict = Depends(require_admin), service: ComplianceService = Depends(get_service)):
    return service.invite_employee(payload)


@app.patch("/employees/{employee_id}/status")
def update_employee_status(employee_id: str, status: str, user: dict = Depends(require_admin), service: ComplianceService = Depends(get_service)):
    try:
        return service.update_employee_status(employee_id, status)
    except ValueError as exc:
        detail = str(exc)
        status_code = 400 if detail == "Invalid status" else 404
        raise HTTPException(status_code=status_code, detail=detail) from exc


@app.get("/sessions")
def sessions(department: str | None = None, user: dict = Depends(get_current_user), service: ComplianceService = Depends(get_service)):
    return service.list_sessions(department, employee_id=None if user["db_role"] == "admin" else user["db_id"])


@app.get("/audit-events")
def audit_events(department: str | None = None, user: dict = Depends(get_current_user), service: ComplianceService = Depends(get_service)):
    return service.list_audit_events(department, employee_id=None if user["db_role"] == "admin" else user["db_id"])


@app.get("/reports/summary")
def reports_summary(department: str | None = None, user: dict = Depends(get_current_user), service: ComplianceService = Depends(get_service)):
    return service.report_summary(role=user["db_role"], department=department, employee_id=user["db_id"])


@app.patch("/audit-events/{event_id}/reviewed")
def mark_audit_reviewed(event_id: str, user: dict = Depends(require_admin), service: ComplianceService = Depends(get_service)):
    try:
        return service.mark_audit_reviewed(event_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.post("/analyze", response_model=ComplianceReport)
def analyze(payload: AnalyzeRequest, user: dict = Depends(get_current_user), service: ComplianceService = Depends(get_service)) -> ComplianceReport:
    if user.get("extension"):
        payload.documentName = "gmail-draft"
        payload.team = "Gmail"
        payload.department = user["department"]
    if not payload.text.strip():
        raise HTTPException(status_code=400, detail="Text is required for analysis.")

    if user["db_role"] != "admin":
        payload.department = user["department"]
    employee_id = user["db_id"]
    report = service.analyze(payload, employee_id=employee_id, gmail=user.get("extension", False))
    logger.info("analysis completed score=%s violations=%s", report.score, report.flaggedSections)
    return report


@app.post("/analyze-upload")
def analyze_upload(
    file: UploadFile = File(...),
    threshold: float = Form(0.62),
    department: str = Form("General"),
    team: str = Form("Workspace"),
    user: dict = Depends(get_current_user),
    service: ComplianceService = Depends(get_service),
) -> dict[str, Any]:
    _, text = parse_upload(file, 80000)
    text = text.replace("\f", "\n")
    if len(team) > 80 or len(department) > 60 or not 0 <= threshold <= 1:
        raise HTTPException(400, "Invalid document settings.")
    payload = AnalyzeRequest(text=text, threshold=threshold, department=department, team=team)
    if user["db_role"] != "admin":
        payload.department = user["department"]
    employee_id = user["db_id"]
    report = service.analyze(payload, employee_id=employee_id)
    logger.info("upload analysis completed score=%s violations=%s", report.score, report.flaggedSections)
    return {"text": text, "report": report.model_dump()}


@app.post("/rewrite/semantic", response_model=RewriteResponse)
async def semantic_rewrite(payload: semantic.Passage, user: dict = Depends(get_current_user)):
    return await semantic.rewrite(payload, user["uid"])


@app.post("/rewrite", response_model=RewriteResponse)
async def rewrite(payload: RewriteRequest, user: dict = Depends(get_current_user)) -> RewriteResponse:
    text = payload.text.strip()
    if not text:
        raise HTTPException(status_code=400, detail="Text is required for rewrite.")

    rewrite_text = rewrite_text_for_compliance(text, payload.policyContext)

    return RewriteResponse(rewrite=rewrite_text)
