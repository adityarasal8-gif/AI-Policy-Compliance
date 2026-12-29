# ComplyLens

[Web preview](https://capgemini-buildathon.web.app) · [API status](https://complylens-ai-api.onrender.com/health) · [Chrome package](https://capgemini-buildathon.web.app/complylens-extension.zip)

The free preview is for synthetic examples. Render's local filesystem can reset on restarts, redeploys and idle spin-downs. Firebase sign-in accounts persist independently. A successful check does not certify compliance and the extension does not intercept Send.

## Use the workspace

1. Sign in with Firebase. Every user starts with an isolated personal workspace containing five sample policies. Review or disable those policies before testing your own rules.
2. In Settings, name your workspace and set the confidence threshold. To grant access, authorize a verified email and department, then share your workspace code directly. No invitation email is sent. The invited user signs in, verifies their email if needed, and enters the code in Settings. The selection is per browser tab.
3. Use Policies to upload a document, view indexed clauses, compare versions, disable or delete it. Use the same filename stem for a new version. Only the latest enabled document version participates. Disabling the latest version never reactivates older versions.
4. Open Scan. Pausing while typing starts a preview request. Run Analysis saves a summary. Inspect retrieved passages, review each suggestion, edit and recheck before sharing. Use Export PDF to print or save the report.
5. Reports summarize recorded checks. Department and policy charts use the last 50 scans. Audit Trail supports review and CSV export. Employees see only their own history.

## Gmail

Extract the ZIP, open chrome://extensions, enable Developer mode and use Load unpacked on the extracted folder. Reload Gmail. In ComplyLens Settings, create and copy a scan key. Paste it into the extension popup and save it. Open a compose window, then click CL or enable live checks in that tab. The subject and body are sent to the deployed API. Attachments are excluded. Live checks are opt-in per tab. The extension never sends email.

The key grants scan access to one workspace for at most one hour. It is kept in Chrome session storage. Creating a new key replaces the previous key. Reconnect after service restarts. Revoke the key in Settings. Use Stop and forget key on shared devices.

## Development

Use Python 3.12 and Node 24.12 or later. Configure apps/web/.env with the Firebase web app's VITE_FIREBASE_API_KEY, VITE_FIREBASE_AUTH_DOMAIN, VITE_FIREBASE_PROJECT_ID, VITE_FIREBASE_STORAGE_BUCKET, VITE_FIREBASE_MESSAGING_SENDER_ID and VITE_FIREBASE_APP_ID. Set FIREBASE_PROJECT_ID in backend/.env to the same project. Enable the intended Firebase sign-in providers. No service-account key or Firestore access is required.

~~~powershell
python -m venv .venv
.venv/Scripts/python.exe -m pip install -r backend/requirements-test.txt
.venv/Scripts/python.exe -m pytest -q
.venv/Scripts/python.exe -m uvicorn backend.app.main:app --port 8000 --no-access-log
~~~

In a separate shell run npm ci, npm run dev:web. Production builds default to the deployed Render API. VITE_API_BASE_URL overrides the website endpoint. The packaged extension is bound to the deployed API and Gmail only. Change its manifest, worker endpoint and Settings link together for other deployments.

## Checks and deployment

~~~powershell
npm run typecheck
npm audit
npm run build
npx playwright install chromium --no-shell
node scripts/smoke.mjs
~~~

The smoke test uses the built website, a disposable Firebase email login, Render, and an isolated Chromium profile with a local Gmail simulator. It deletes the test login in a finally block. Synthetic checks remain in the temporary workspace until the server resets. Add --published to run against Hosting. It never opens an actual inbox.

Render builds the release/complylens-secure branch with pip install -r backend/requirements.txt and runs a single Uvicorn process. Keep WEB_ORIGINS restricted to the frontend origins. After building the site and ZIP, deploy using firebase deploy --only hosting --project capgemini-buildathon. See [backend details](backend/README.md) before changing retrieval or model settings.

## Production boundaries

Use durable encrypted storage, implement retention and deletion controls, centrally managed membership and revocation, scan uploaded files in an isolated service, enforce quotas at the network edge, and validate retrieval and false negatives against approved policy examples before processing company data. Do not rely on this preview as a regulatory determination or a delivery-control system.
