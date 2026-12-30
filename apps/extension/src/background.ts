import type { ComplianceReport } from "@complylens/shared";

const api = "https://complylens-ai-api.onrender.com";
type Device = { device: string; expiresAt: number; privateKey: CryptoKey };

// IndexedDB can store a non-exportable CryptoKey. No reusable bearer secret
// goes into Chrome storage, a content script, or the page.
async function deviceRecord(next?: Device | null): Promise<Device | undefined> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("complylens-devices", 1);
    const fail = () => reject(new Error("Chrome could not access the device key."));
    open.onupgradeneeded = () => open.result.createObjectStore("devices");
    open.onerror = fail;
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("devices", next === undefined ? "readonly" : "readwrite");
      const store = tx.objectStore("devices");
      const request = next === undefined ? store.get("current")
        : next === null ? store.delete("current") : store.put(next, "current");
      tx.oncomplete = () => { db.close(); resolve(next === undefined ? request.result : next ?? undefined); };
      tx.onabort = () => { db.close(); fail(); };
    };
  });
}

function encode(bytes: ArrayBuffer) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

async function pair(code: string) {
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const publicKey = encode(await crypto.subtle.exportKey("raw", keys.publicKey));
  const response = await fetch(api + "/extension/pair", {
    method: "POST", credentials: "omit", redirect: "error", signal: AbortSignal.timeout(90000),
    headers: {"Content-Type":"application/json"}, body: JSON.stringify({code, publicKey})
  });
  if (!response.ok) throw new Error("Pairing failed. Create a fresh code in Settings and try again.");
  const {device, expiresAt} = await response.json();
  await deviceRecord({ device, expiresAt, privateKey: keys.privateKey });
  await chrome.storage.session.clear();
  return expiresAt;
}

let lastTime = 0;
async function signedPost(path: "/analyze" | "/rewrite/semantic" | "/extension/disconnect", body: string, signal: AbortSignal) {
  const record = await deviceRecord();
  if (!record || record.expiresAt <= Date.now()/1000) throw new Error("Reconnect Gmail in Settings.");
  lastTime = Math.max(Date.now(), lastTime + 1);
  const timestamp = String(lastTime);
  const bytes = new TextEncoder().encode([timestamp, "POST", path, body].join("\n"));
  const signature = await crypto.subtle.sign({name:"ECDSA", hash:"SHA-256"}, record.privateKey, bytes);
  return fetch(api + path, {
    method: "POST", redirect: "error", credentials: "omit", signal, body,
    headers: { Authorization: "Bearer " + record.device, "Content-Type": "application/json",
      "X-CL-Time": timestamp, "X-CL-Signature": encode(signature) }
  });
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL("popup.html")) return false;
  void (async () => {
    if (message.type === "pair") return {expiresAt: await pair(message.code)};
    if (message.type === "forget") {
      await chrome.storage.session.clear();
      try {
        if (await deviceRecord()) {
          const result = await signedPost("/extension/disconnect", "{}", AbortSignal.timeout(15000));
          if (!result.ok && result.status !== 401) throw new Error();
        }
      } catch {
        throw new Error("Local key removed. Revoke the connection in Settings to confirm disconnection.");
      } finally {
        await deviceRecord(null);
      }
      return {expiresAt: 0};
    }
    return {expiresAt: (await deviceRecord())?.expiresAt ?? 0};
  })().then(reply, e => reply({error: e.message || "Could not connect."}));
  return true;
});

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== "complylens-backend" || port.sender?.id !== chrome.runtime.id ||
      !port.sender.url?.startsWith("https://mail.google.com/")) return;
  const controller = new AbortController();
  port.onDisconnect.addListener(() => controller.abort());
  port.onMessage.addListener(async ({requestId, type, payload}) => {
    const reply = (result: object) => {
      if (!controller.signal.aborted) port.postMessage({ requestId, ...result });
    };
    try {
      const { live } = await chrome.storage.session.get("live");
      const rewriting = type === "rewrite" && payload?.consent === true;
      if ((!rewriting && type !== "analyze") || typeof payload?.text !== "string" || (payload.preview && !live))
        throw new Error("Live checks are paused.");
      const response = await signedPost(rewriting ? "/rewrite/semantic" : "/analyze", JSON.stringify(rewriting ? {text:payload.text,consent:true} : {
        text: payload.text, preview: Boolean(payload.preview), documentName:"gmail-draft"
      }), AbortSignal.any([controller.signal, AbortSignal.timeout(rewriting ? 12000 : 90000)]));
      const json = await response.json();
      if (!response.ok) throw new Error(json.detail || "Scan unavailable.");
      reply({ok:true, json:json as ComplianceReport});
    } catch (e) {
      reply({ok:false,error:e instanceof Error ? e.message : "Could not check draft."});
    }
  });
});
