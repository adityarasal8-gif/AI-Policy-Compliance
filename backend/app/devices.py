"""One-time pairing and proof of possession for scan-only Gmail clients."""
import base64
import hmac
import json
import re
import secrets
from threading import Lock
import time

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature
from fastapi import HTTPException

from .durable import Conflict, digest, pack


class MemoryDevices:
    """For development without Firestore only."""
    def __init__(self):
        self.entries = {}
        self.lock = Lock()

    def get(self, key):
        with self.lock:
            return self.entries.get(key, (None, None))

    def commit(self, key, version, data):
        with self.lock:
            if self.entries.get(key, (None, None))[1] != version:
                raise Conflict()
            if data is None:
                self.entries.pop(key, None)
            else:
                self.entries[key] = data, secrets.token_hex(16)


def slot(uid):
    return digest(uid.encode())


def deny():
    raise HTTPException(401, "Connection expired or invalid. Reconnect Gmail in Settings.")


def issue(store, user):
    uid = user["uid"]
    claims = user["claims"]
    ttl = min(300, int(claims["exp"] - time.time()))
    if ttl <= 0:
        deny()
    key = "devices/" + slot(uid)
    _, version = store.get(key)
    code = "clx_" + slot(uid) + "." + secrets.token_urlsafe(32)
    # No Firebase session tokens or passwords are retained.
    record = {"claims": {k: claims.get(k) for k in ("uid", "email", "email_verified")},
              "workspace": user["workspace"], "code": digest(code.encode()), "until": time.time() + ttl}
    store.commit(key, version, pack(record))
    return {"token": code, "expiresIn": ttl}


def get_record(store, device):
    key = "devices/" + device
    data, version = store.get(key)
    record = json.loads(data) if data else {}
    if record.get("until", 0) <= time.time():
        deny()
    return key, version, record


def public_key(value):
    try:
        return ec.EllipticCurvePublicKey.from_encoded_point(
            ec.SECP256R1(), base64.b64decode(value, validate=True))
    except (TypeError, ValueError):
        deny()


def pair(store, code, public):
    match = re.fullmatch(r"clx_([0-9a-f]{64})\.[\w-]{43}", code, re.ASCII)
    if not match:
        deny()
    device = match[1]
    key, version, record = get_record(store, device)
    if not hmac.compare_digest(record.pop("code", ""), digest(code.encode())):
        deny()
    public_key(public)
    record.update(public=public, until=int(time.time()) + 30 * 86400, last=0)
    store.commit(key, version, pack(record))
    return {"device": "cld_" + device, "expiresAt": record["until"]}


def authenticate(store, device, path, timestamp, signature, body):
    if path not in ("/analyze", "/rewrite/semantic", "/extension/disconnect"):
        raise HTTPException(403, "Scan access only.")
    if not re.fullmatch(r"cld_[0-9a-f]{64}", device) or not re.fullmatch(r"[0-9]{13}", timestamp):
        deny()
    if abs(int(timestamp) - time.time() * 1000) > 120_000 or len(signature) > 100:
        deny()
    key, version, record = get_record(store, device[4:])
    if "public" not in record or int(timestamp) <= record["last"]:
        deny()
    try:
        raw = base64.b64decode(signature, validate=True)
        if len(raw) != 64:
            deny()
        der = encode_dss_signature(int.from_bytes(raw[:32], "big"), int.from_bytes(raw[32:], "big"))
        message = f"{timestamp}\nPOST\n{path}\n".encode() + body
        public_key(record["public"]).verify(der, message, ec.ECDSA(hashes.SHA256()))
    except (ValueError, InvalidSignature):
        deny()
    record["last"] = int(timestamp)
    # Compare-and-set also rejects concurrent replays and revocation races.
    store.commit(key, version, None if path == "/extension/disconnect" else pack(record))
    return record["claims"], record["workspace"]


def revoke(store, uid):
    key = "devices/" + slot(uid)
    data, version = store.get(key)
    if data:
        store.commit(key, version, None)


def status(store, uid, workspace):
    data, _ = store.get("devices/" + slot(uid))
    record = json.loads(data) if data else {}
    if record.get("workspace") != workspace or record["until"] <= time.time():
        return {"state": "disconnected"}
    return {"state": "connected" if "public" in record else "pairing", "expiresAt": record["until"]}
