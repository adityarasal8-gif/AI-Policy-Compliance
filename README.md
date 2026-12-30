# ComplyLens

[Web preview](https://capgemini-buildathon.web.app) · [API status](https://complylens-ai-api.onrender.com/health) · [Chrome package](https://capgemini-buildathon.web.app/complylens-extension.zip)

The free preview is for synthetic examples. The hosted API stores policies, original uploads, account settings, membership, redacted sessions and audit events in Cloud Firestore. Local development uses SQLite. Firebase sign-in accounts persist independently. A successful check does not certify compliance and the extension does not intercept Send.

## Use the workspace

1. Sign in with Firebase. Every user starts with an isolated personal workspace containing five sample policies. Review or disable those policies before testing your own rules.
2. In Settings, name your workspace and set the confidence threshold. To grant access, authorize a verified email and department, then share your workspace code directly. No invitation email is sent. The invited user signs in, verifies their email if needed, and enters the code in Settings. The selection is per browser tab.
3. Use Policies to upload a document, view indexed clauses, compare versions, disable or delete it. Use the same filename stem for a new version. Only the latest enabled document version participates. Disabling the latest version never reactivates older versions.
4. Open Scan. Pausing while typing starts a preview request. Run Analysis saves a summary. Inspect retrieved passages, review each suggestion, edit and recheck before sharing. Use Export PDF to print or save the report.
5. Reports summarize recorded checks. Department and policy charts use the last 50 scans. Audit Trail supports review and CSV export. Employees see only their own history.

## Optional AI editing

Select a passage in the web editor or choose **Rewrite with AI** in a scan result on the website or in Gmail. This sends the indicated text (up to 1,200 characters) to Groq through ComplyLens. For tone findings the source is the flagged sentence. For other eligible findings it is the policy suggestion. A clean draft uses the short draft or Gmail body. Review the proposal before choosing **Apply AI edit**. Check the updated draft again. Automatic previews do not request AI edits. Keep personal, company and confidential information out of the preview.

## Gmail

Extract the ZIP, open chrome://extensions, enable Developer mode and use Load unpacked on the extracted folder. Reload Gmail. In ComplyLens Settings → Gmail, create and copy a pairing code. Paste it into the extension popup and select Pair device. Open a compose window, then click CL or enable live checks in that tab. The subject and body are sent to the deployed API. Attachments are excluded. Live checks are opt-in per tab. The extension never sends email.

A code expires in at most five minutes and pairs one Chrome profile for 30 days. The extension stores a non-exportable P-256 signing key in IndexedDB. Each scan signs its timestamp, method, path and body. The server checks the device record, timestamp, workspace and membership. Pairing another device, website sign-out, workspace changes and revocation invalidate the previous connection. Use Disconnect device on shared computers. Use a separate Chrome profile for each workspace. The pairing belongs to that profile and does not verify which Gmail account is open.

### Hosted storage

The Render service requires COMPLYLENS_FIRESTORE_AUTH supplied as a protected environment variable with the dedicated Firebase identity UID, refresh credential and Firebase API key. Never commit those values. The identity UID must match the backend-only rule in firestore.rules. The rules preserve the existing signed-in client access outside complylensPrivate. Audit that separate legacy access before storing any other data there.

The server uses a conditional Firestore commit for the workspace manifest, changed compressed SQLite blocks and any original file parts. A failed read never initializes a replacement workspace. A write conflict returns 409 and storage errors return 503. Refresh before retrying. Cloud Firestore free quotas apply, including 1 GiB total storage, 50,000 reads and 20,000 writes per day. Each signed scan updates the anti-replay counter. Monitor quotas in Firebase. Persistence across restarts does not protect against deletion. The free deployment has no automatic backups.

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
node --experimental-strip-types scripts/test-semantic.mjs
npm run typecheck
npm audit
npm run build
npx playwright install chromium --no-shell
node scripts/smoke.mjs
~~~

The smoke test uses the built website, a disposable Firebase email login, Render, and an isolated Chromium profile with a local Gmail simulator. It deletes the test login in a finally block. Synthetic checks remain in an isolated Firestore workspace until explicitly cleaned up. Use --published --restart to allow a 125-second window for an operator to restart the API and validate the same Chrome profile. Add --published to run against Hosting. It never opens an actual inbox.

Render builds the release/complylens-secure branch with pip install -r backend/requirements.txt and runs a single Uvicorn process. Keep WEB_ORIGINS restricted to the frontend origins. After building the site and ZIP, deploy using firebase deploy --only hosting --project capgemini-buildathon. See [backend details](backend/README.md) before changing retrieval or model settings.

## Production boundaries

Implement backups, retention and deletion controls, centrally managed membership and revocation, scan uploaded files in an isolated service, enforce quotas at the network edge, and validate retrieval and false negatives against approved policy examples before processing company data. Do not rely on this preview as a regulatory determination or a delivery-control system.
