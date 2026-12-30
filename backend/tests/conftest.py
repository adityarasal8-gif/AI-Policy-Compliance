import base64
import json
import time

import pytest
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, utils

from backend.app import main
from backend.app.devices import MemoryDevices


@pytest.fixture(autouse=True)
def local_only(monkeypatch):
    monkeypatch.setattr(main, "cloud", None)
    monkeypatch.setattr(main, "grants", MemoryDevices())


@pytest.fixture
def pair_device():
    def pair(client, token):
        private = ec.generate_private_key(ec.SECP256R1())
        pub = private.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
        payload = {"code": token, "publicKey": base64.b64encode(pub).decode()}
        response = client.post("/extension/pair", json=payload)
        assert response.status_code == 200
        assert client.post("/extension/pair", json=payload).status_code == 401
        auth = {"Authorization": "Bearer " + response.json()["device"]}
        last = 0

        def signed(data, path="/analyze"):
            nonlocal last
            last = max(last + 1, int(time.time()*1000))
            raw = json.dumps(data, ensure_ascii=False).encode()
            signed_bytes = f"{last}\nPOST\n{path}\n".encode() + raw
            sig = private.sign(signed_bytes, ec.ECDSA(hashes.SHA256()))
            encoded = base64.b64encode(b"".join(n.to_bytes(32, "big") for n in utils.decode_dss_signature(sig)))
            return {"content": raw, "headers": {**auth, "Content-Type": "application/json",
                "X-CL-Time": str(last), "X-CL-Signature": encoded.decode()}}
        return auth, signed
    return pair
