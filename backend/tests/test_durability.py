import os
import time

import pytest
from fastapi.testclient import TestClient
from backend.app import durable, main
from backend.app.models import CompanySettings


class Documents:
    def __init__(self):
        self.data = {}
        self.versions = {}
        self.fail = False

    def get(self, path):
        return self.data.get(path), self.versions.get(path)

    def read_many(self, paths):
        return {k: self.data[k] for k in paths if k in self.data}

    def commit(self, path, version, data, changes=None):
        if self.fail:
            raise durable.StorageUnavailable()
        if version != self.versions.get(path):
            raise durable.Conflict()
        for key, value in {path: data, **(changes or {})}.items():
            if value is None:
                self.data.pop(key, None)
            else:
                self.data[key] = value
        self.versions[path] = (version or 0) + 1
        return self.versions[path]


@pytest.fixture
def store(monkeypatch):
    db = Documents()
    monkeypatch.setattr(main, "cloud", db)
    monkeypatch.setattr(main, "grants", db)
    monkeypatch.setattr(main, "verify_token", lambda uid: {
        "uid":uid, "email":uid+"@example.com", "email_verified":True, "exp":time.time()+3600})
    return db


client = TestClient(main.app)
owner = {"Authorization":"Bearer cloud-admin"}


def test_cloud_restart_and_pairing(store, pair_device):
    workspace = client.get("/me", headers=owner).json()["workspaceId"]
    assert client.post("/settings/company", headers=owner, json={"organizationId":workspace,
        "organizationName":"Durable test", "threshold":.67}).is_success
    assert client.post("/employees", headers=owner, json={"email":"employee@example.com","department":"HR"}).is_success
    result = client.post("/upload-policy", headers=owner, files={"file":("doc.txt", b"Never publish project Falcon.")},
                         data={"policy_name":"Secret projects"})
    assert result.is_success
    member = {"Authorization":"Bearer employee","X-Workspace-Id":workspace}
    assert client.get("/me", headers=member).json()["role"] == "employee"
    token = client.post("/extension/connect", headers=member).json()["token"]
    assert not any(token.encode() in data for data in store.data.values())
    auth, signed = pair_device(client, token)
    first = signed({"text":"I will publish project Falcon."})
    assert client.post("/analyze", **first).json()["violations"][0]["policyName"] == "Secret projects"
    assert client.post("/analyze", **first).status_code == 401
    tampered = signed({"text":"Sample"})
    tampered["content"] = b'{"text":"changed"}'
    assert client.post("/analyze", **tampered).status_code == 401
    event = client.get("/audit-events", headers=owner).json()[0]
    assert client.patch("/audit-events/"+event["id"]+"/reviewed", headers=owner).is_success
    # Cold start with no local SQLite files, caches, sessions or grant map.
    durable._cache.clear()
    main.services.clear()
    main.recent.clear()
    assert client.get("/me", headers=owner).json()["workspaceName"] == "Durable test"
    assert client.get("/audit-events", headers=owner).json()[0]["status"] == "reviewed"
    assert client.get("/sessions", headers=member).json()[0]["department"] == "HR"
    assert client.get("/policies/file?policy=Secret%20projects", headers=owner).content == b"Never publish project Falcon."
    assert client.post("/analyze", **signed({"text":"Another sample."})).is_success
    assert client.get("/extension/connect", headers=member).json()["state"] == "connected"
    assert client.get("/sessions", headers=auth).status_code == 403
    employee = client.get("/employees", headers=owner).json()[0]
    assert client.patch("/employees/"+employee["id"]+"/status?status=disabled", headers=owner).is_success
    assert client.post("/analyze", **signed({"text":"Another sample."})).status_code == 403


def test_compare_and_set_and_fail_closed(store):
    a = durable.CloudWorkspace(store, "a", create=True)
    b = durable.CloudWorkspace(store, "a", create=True)
    a.update_settings(CompanySettings(organizationName="Correct"))
    with pytest.raises(durable.Conflict):
        b.update_settings(CompanySettings(organizationName="Stale"))
    store.fail = True
    assert client.post("/analyze", headers=owner, json={"text":"never saved"}).status_code == 503
    store.fail = False
    assert not client.get("/sessions", headers=owner).json()
    assert durable.CloudWorkspace(store, "a", create=False).settings.organizationName == "Correct"
    durable._cache.clear()
    store.data.pop("workspaces/a/parts/0")
    with pytest.raises(durable.StorageUnavailable):
        durable.CloudWorkspace(store, "a", create=False)


def test_original_versions_and_delete(store):
    def load():
        durable._cache.clear()
        return durable.CloudWorkspace(store, "multi", create=True)
    content = os.urandom(5_000_000)
    load().upload_policy("First text", "File", "Test", "Compliance", raw_bytes=content, original_filename="test.pdf")
    load().upload_policy("Second text", "File", "Test", "Compliance", raw_bytes=b"second")
    assert load().get_policy_file("File", 1)[0].name == "download"
    reader = load()
    assert reader.get_policy_file("File", 1)[0].read_bytes() == content
    assert reader.get_policy_file("File")[0].read_bytes() == b"second"
    load().delete_policy("File")
    assert not any("/files/" in path for path in store.data)
    assert not any(x.policy == "File" for x in load().list_policy_versions())


def test_replacement_and_disconnect(store, pair_device):
    def connect():
        token = client.post("/extension/connect", headers=owner).json()["token"]
        return pair_device(client, token)[1]
    original = connect()
    new = connect()
    assert client.post("/analyze", **original({"text":"Old"})).status_code == 401
    assert client.post("/extension/disconnect", **new({}, "/extension/disconnect")).is_success
    assert client.post("/analyze", **new({"text":"Revoked"})).status_code == 401


def test_first_write_can_disable_starters(store):
    policies = client.get("/policies", headers=owner).json()
    assert len(policies) == 5
    for row in policies:
        result = client.patch("/policies/" + row["id"], headers=owner, json={"enabled": False})
        assert result.is_success and result.json()["enabled"] is False
    assert client.get("/me", headers=owner).json()["policyChunks"] == 0
    assert all(not p["enabled"] for p in client.get("/policies", headers=owner).json())
