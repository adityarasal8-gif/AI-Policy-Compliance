"""Private Firestore storage with conditional, atomic workspace commits.

The Render disk holds only request-local scratch copies. Every mutation, including
the audit row and any original file, must commit before the endpoint returns.
"""
from __future__ import annotations

import base64
from collections import OrderedDict
import hashlib
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Lock
import time
from urllib.parse import quote
import zlib

import requests

from .services import ComplianceService


class StorageUnavailable(Exception):
    pass


class Conflict(StorageUnavailable):
    pass


def pack(value):
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False).encode()


def digest(data):
    return hashlib.sha256(data).hexdigest()


class Firestore:
    """Use a dedicated Firebase identity subject to Firestore security rules."""
    def __init__(self, project):
        self.base = f"projects/{project}/databases/(default)/documents"
        self.url = "https://firestore.googleapis.com/v1/" + self.base
        self.lock = Lock()
        self.token = None
        self.expires = 0

    def identity(self):
        with self.lock:
            if self.token and time.monotonic() < self.expires:
                return self.token
            try:
                config = json.loads(os.environ["COMPLYLENS_FIRESTORE_AUTH"])
                result = requests.post("https://securetoken.googleapis.com/v1/token",
                    params={"key": config["key"]}, timeout=(5, 15), allow_redirects=False,
                    data={"grant_type": "refresh_token", "refresh_token": config["refresh"]})
                result.raise_for_status()
                data = result.json()
                if data["user_id"] != config["uid"]:
                    raise StorageUnavailable()
                self.token = data["id_token"]
                self.expires = time.monotonic() + int(data["expires_in"]) - 180
                return self.token
            except (KeyError, ValueError, requests.RequestException):
                raise StorageUnavailable() from None

    def request(self, method, path, payload=None):
        try:
            result = requests.request(method, self.url + path, json=payload,
                headers={"Authorization": "Bearer " + self.identity()},
                timeout=(5, 30), allow_redirects=False)
            if result.status_code == 404 and method == "GET" and result.json().get("error", {}).get("status") == "NOT_FOUND":
                return None
            if result.status_code == 409 or (result.status_code == 400 and
                    result.json().get("error", {}).get("status") == "FAILED_PRECONDITION"):
                raise Conflict()
            if result.status_code == 401:
                self.expires = 0
            if result.status_code != 200:
                raise StorageUnavailable()
            return result.json()
        except (ValueError, requests.RequestException):
            raise StorageUnavailable() from None

    def name(self, path):
        return self.base + "/complylensPrivate/v1/" + path

    @staticmethod
    def decode(doc):
        try:
            return base64.b64decode(doc["fields"]["data"]["bytesValue"], validate=True)
        except (KeyError, ValueError, TypeError):
            raise StorageUnavailable() from None

    def get(self, path):
        doc = self.request("GET", "/complylensPrivate/v1/" + path)
        if doc is None:
            return None, None
        return self.decode(doc), doc["updateTime"]

    def read_many(self, paths):
        result = {}
        for i in range(0, len(paths), 12):
            names = {self.name(k): k for k in paths[i:i+12]}
            rows = self.request("POST", ":batchGet", {"documents": list(names)})
            for row in rows:
                doc = row.get("found")
                if not doc or doc["name"] not in names:
                    raise StorageUnavailable()
                result[names[doc["name"]]] = self.decode(doc)
        return result

    def commit(self, path, version, value, changes=None):
        # The first write guards the whole batch, including any old block deletes.
        writes = []
        for key, data in [(path, value), *(changes or {}).items()]:
            name = self.name(key)
            if data is None:
                write = {"delete": name}
            else:
                if len(data) > 950_000:
                    raise StorageUnavailable()
                fields = {"data": {"bytesValue": base64.b64encode(data).decode("ascii")}}
                write = {"update": {"name": name, "fields": fields}}
            if key == path:
                write["currentDocument"] = {"updateTime": version} if version else {"exists": False}
            writes.append(write)
        if len(writes) > 500 or len(pack(writes)) > 10_000_000:
            raise StorageUnavailable()
        response = self.request("POST", ":commit", {"writes": writes})
        return response["writeResults"][0].get("updateTime")


# Cache validated database blocks only. The manifest is always read from
# Firestore, so falling back to a stale local copy on failure is impossible.
BLOCK = 256 * 1024
_cache = OrderedDict()
_cache_lock = Lock()


def cache_blocks(values):
    with _cache_lock:
        _cache.update(values)
        while len(_cache) > 96:
            _cache.popitem(last=False)


def restore(store, prefix, hashes, cache=False):
    paths = [f"{prefix}/parts/{i}" for i in range(len(hashes))]
    blocks = {}
    if cache:
        with _cache_lock:
            blocks = {p: _cache[p, h] for p, h in zip(paths, hashes) if (p, h) in _cache}
    missing = [path for path in paths if path not in blocks]
    rows = store.read_many(missing) if missing else {}
    for i, path in enumerate(paths):
        if path in blocks:
            continue
        try:
            raw = zlib.decompress(rows[path])
        except (KeyError, zlib.error):
            raise StorageUnavailable() from None
        if len(raw) > BLOCK or digest(raw) != hashes[i]:
            raise StorageUnavailable()
        blocks[path] = raw
    if cache:
        cache_blocks({(p, h): blocks[p] for p, h in zip(paths, hashes)})
    return b"".join(blocks[p] for p in paths)


def split(prefix, raw, previous, changes):
    hashes = []
    for offset in range(0, len(raw), BLOCK):
        chunk = raw[offset:offset+BLOCK]
        h = digest(chunk)
        i = len(hashes)
        if i >= len(previous) or previous[i] != h:
            changes[f"{prefix}/parts/{i}"] = zlib.compress(chunk, 3)
        hashes.append(h)
    for i in range(len(hashes), len(previous)):
        changes[f"{prefix}/parts/{i}"] = None
    return hashes


class CloudWorkspace(ComplianceService):
    def __init__(self, store, workspace, *, create):
        self.store = store
        self.root = "workspaces/" + workspace
        data, self.version = store.get(self.root)
        if data is None and not create:
            raise PermissionError("Unknown workspace")
        self.temp = TemporaryDirectory(prefix="complylens-")
        path = Path(self.temp.name) / "state.sqlite3"
        self.files = {}
        self.hashes = []
        self.pending = {}
        if data is not None:
            try:
                manifest = json.loads(data)
                if manifest["format"] != 1 or not manifest["blocks"]:
                    raise StorageUnavailable()
                self.files = manifest["files"]
                self.hashes = manifest["blocks"]
                path.write_bytes(restore(store, self.root, self.hashes, cache=True))
            except (KeyError, TypeError, ValueError):
                raise StorageUnavailable() from None
        super().__init__(path)

    def persist(self):
        changes = dict(self.pending)
        hashes = split(self.root, self.storage.path.read_bytes(), self.hashes, changes)
        manifest = pack({"format": 1, "blocks": hashes, "files": self.files})
        self.version = self.store.commit(self.root, self.version, manifest, changes)
        self.hashes = hashes
        self.pending.clear()

    def file_key(self, policy, version):
        return self._slug(policy) + "-" + str(version)

    def _save_policy_file(self, policy, version, raw_bytes, original_filename):
        key = self.file_key(policy, version)
        path = self.root + "/files/" + key
        parts = split(path, raw_bytes, [], self.pending)
        self.files[key] = {"parts": parts, "name": self._safe_filename(original_filename or "policy.bin")[-110:]}

    def _policy_file_info(self, policy, version):
        entry = self.files.get(self.file_key(policy, version))
        if not entry:
            return None
        return {"fileUrl": f"/policies/file?policy={quote(policy)}&version={version}",
                "originalFilename": entry["name"], "mimeType": "application/octet-stream"}

    def get_policy_file(self, policy, version=None):
        if version is None:
            version = max((r.version for r in self.policy_store.references if r.policy == policy), default=0)
        key = self.file_key(policy, version)
        entry = self.files.get(key)
        if not entry:
            raise ValueError("Policy file not found")
        path = Path(self.temp.name) / "download"
        path.write_bytes(restore(self.store, self.root + "/files/" + key, entry["parts"]))
        return path, entry["name"], "application/octet-stream"

    def delete_policy(self, policy):
        for key in list(self.files):
            if key.startswith(self._slug(policy) + "-"):
                split(self.root + "/files/" + key, b"", self.files.pop(key)["parts"], self.pending)
        super().delete_policy(policy)
