import type { ComplianceReport } from "@complylens/shared";

const api = "https://complylens-ai-api.onrender.com";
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
      const { token, live } = await chrome.storage.session.get(["token","live"]);
      if (!token) throw new Error("Connect a scan key in the extension popup.");
      if (type !== "analyze" || typeof payload?.text !== "string" || (payload.preview && !live))
        throw new Error("Live checks are paused.");
      const response = await fetch(api + "/analyze", {
        method: "POST", redirect:"error", credentials:"omit",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(90000)]),
        headers: { Authorization: "Bearer " + token, "Content-Type":"application/json" },
        body: JSON.stringify({ text:payload.text, preview:Boolean(payload.preview), documentName:"gmail-draft" })
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json.detail || "Scan unavailable.");
      reply({ok:true, json:json as ComplianceReport});
    } catch (e) {
      reply({ok:false,error:e instanceof Error ? e.message : "Could not check draft."});
    }
  });
});
