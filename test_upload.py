"""Manual smoke test for a running local service, never executed on test collection."""
import os
import requests


if __name__ == "__main__":
    response = requests.post("http://localhost:8000/upload-policy",
                             headers={"Authorization": "Bearer " + os.environ["FIREBASE_ID_TOKEN"]},
                             files={"file": ("test.txt", b"Never publish internal files.")},
                             data={"policy_name": "Test"}, timeout=15)
    response.raise_for_status()
    print(response.json())
