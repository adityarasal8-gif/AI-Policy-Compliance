import { applyRewrite, editError, semanticEdit, type ComplianceReport, type RewriteResponse, type Violation } from "@complylens/shared";

const FAB_ID = "complylens-fab";
const TOOLTIP_ID = "complylens-tooltip";

const AUTO_SCAN_IDLE_MS = 900;
const PANEL_MIN_WIDTH = 260;
const PANEL_MAX_WIDTH = 360;
const PANEL_MIN_HEIGHT = 240;
const PANEL_GAP = 16;

type DraftSnapshot = {
  subject: string;
  body: string;
  combined: string;
};

let latestReport: ComplianceReport | null = null;
let latestSubject = "";
let latestBody = "";
let latestCombined = "";
let liveScanTimer = 0;
let generation = 0;
let draftOwner: HTMLElement | null = null;
let active: HTMLElement | null = null;
let live = false;
let lastError = "";
const selector = '[contenteditable="true"][role="textbox"][aria-label*="Message Body"], [contenteditable="true"][role="textbox"][g_editable="true"], div.Am.Al.editable[contenteditable="true"]';

function invalidate() {
  generation++;
  clearTimeout(liveScanTimer);
  latestReport = null;
  latestCombined = "";
  lastError = "";
  hideTooltip();
  updateHighlights();
}

function initialize() {
  injectStyles();
  positionFab();
  let queued = false;
  const observer = new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      if (draftOwner && getCompose() !== draftOwner) {
        draftOwner = null;
        invalidate();
      }
      positionFab();
    });
  });
  observer.observe(document.body, { childList:true, subtree:true, attributeFilter:["aria-hidden","class"] });
  window.addEventListener("resize", positionFab, { passive:true });
  window.addEventListener("scroll", positionFab, { passive:true, capture:true });
  document.addEventListener("focusin", event => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const compose = target.closest<HTMLElement>(selector) ??
      target.closest('[role="dialog"]')?.querySelector<HTMLElement>(selector);
    if (compose && active !== compose) {
      active = compose;
      invalidate();
      positionFab();
    }
  }, true);
  document.addEventListener("input", event => {
    if (!(event.target instanceof HTMLElement)) return;
    if (!getCompose()?.contains(event.target) && event.target !== getSubjectInput()) return;
    invalidate();
    if (live) liveScanTimer = window.setTimeout(() => {
      if (getDraftSnapshot().combined) void scanDraft(true);
    }, AUTO_SCAN_IDLE_MS);
  }, true);

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "live") {
      live = Boolean(message.enabled);
      invalidate();
      sendResponse({ok:true});
      return false;
    }
    if (message?.type === "getSnapshot") {
      sendResponse(getCurrentState());
      return false;
    }
    if (message?.type === "scanCurrentDraft") {
      void scanDraft().then(() => sendResponse(getCurrentState()));
      return true;
    }
    if (message?.type === "applyCurrentRewrite") {
      const violation = latestReport?.violations.find(v => v.id === message.id);
      if (!violation) { sendResponse({ok:false}); return false; }
      void applyViolationRewrite(violation).then(ok => sendResponse({ok}));
      return true;
    }
    return false;
  });
}

function injectStyles() {
  if (document.getElementById("complylens-styles")) return;
  const style = document.createElement("style");
  style.id = "complylens-styles";
  style.textContent = `
    ::highlight(complylens-violations) {
      background-color: rgba(254, 226, 226, 0.6);
      text-decoration: underline wavy #ef4444;
      color: #991b1b;
    }
  `;
  document.head.appendChild(style);
}

function getCompose() {
  const visible = Array.from(document.querySelectorAll<HTMLElement>(selector))
    .filter(el => el.getClientRects().length && !el.closest('[aria-hidden="true"]'));
  return active && visible.includes(active) ? active : visible.at(-1) ?? null;
}

function getComposeAnchor() {
  const compose = getCompose();
  if (!compose) return null;
  return compose.closest<HTMLElement>('div[role="dialog"]') ?? compose;
}

function getSubjectInput() {
  const anchor = getComposeAnchor();
  if (!anchor) return null;
  return anchor.querySelector<HTMLInputElement>('input[name="subjectbox"], textarea[name="subjectbox"]');
}

function getSubjectText() {
  return getSubjectInput()?.value ?? "";
}

function setSubjectText(text: string) {
  const subject = getSubjectInput();
  if (!subject) return false;
  subject.focus();
  subject.select();
  return document.execCommand("insertText", false, text);
}

function getComposeText() {
  return getCompose()?.innerText ?? "";
}

function replaceQuoteInCompose(quote: string, rewrite: string) {
  const compose = getCompose();
  if (!compose) return false;
  const walker = document.createTreeWalker(compose, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const index = node.textContent?.indexOf(quote) ?? -1;
    if (index < 0) continue;
    const range = new Range();
    range.setStart(node,index);
    range.setEnd(node,index+quote.length);
    compose.focus();
    const selection = window.getSelection();
    if (!selection) return false;
    selection.removeAllRanges();
    selection.addRange(range);
    return document.execCommand("insertText", false, rewrite);
  }
  return false;
}

function getDraftSnapshot(): DraftSnapshot {
  const subject = getSubjectText().trim();
  const body = getComposeText().trim();
  const combined = [subject, body].filter(Boolean).join("\n\n");
  return { subject, body, combined };
}

function setLatestSnapshot(snapshot: DraftSnapshot) {
  latestSubject = snapshot.subject;
  latestBody = snapshot.body;
  latestCombined = snapshot.combined;
}

function getCurrentState() {
  return {
    snapshot: getDraftSnapshot(),
    report: latestReport,
    error: lastError,
  };
}

type BackendPortResponse<T> = {
  ok: boolean;
  status?: number;
  json?: T;
  text?: string;
  error?: string;
};

function requestBackendViaPort<T>(type: "analyze" | "rewrite", payload: Record<string, unknown>) {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const port = chrome.runtime.connect({ name: "complylens-backend" });
    const requestId = `req-${Date.now()}-${Math.random().toString(16).slice(2)}`;

    const finish = (result: T | Error) => {
      if (settled) return;
      settled = true;
      port.onMessage.removeListener(onMessage);
      port.onDisconnect.removeListener(onDisconnect);
      if (result instanceof Error) {
        reject(result);
      } else {
        resolve(result);
      }
      try {
        port.disconnect();
      } catch {
        // Ignore disconnect races after the response has already arrived.
      }
    };

    const onMessage = (response: BackendPortResponse<T> & { requestId?: string }) => {
      if (response.requestId !== requestId) return;
      if (!response.ok) {
        finish(new Error(response.text || response.error || `status=${response.status ?? "unknown"}`));
        return;
      }
      if (response.json == null) {
        finish(new Error("No backend response payload"));
        return;
      }
      finish(response.json);
    };

    const onDisconnect = () => {
      const lastError = chrome.runtime.lastError;
      if (lastError) {
        finish(new Error(lastError.message));
        return;
      }
      finish(new Error("Backend connection closed before a response was received."));
    };

    port.onMessage.addListener(onMessage);
    port.onDisconnect.addListener(onDisconnect);
    port.postMessage({ requestId, type, payload });
  });
}

async function analyzeDraft(text:string, preview=false) {
  return requestBackendViaPort<ComplianceReport>("analyze", {text, preview});
}

function setStyles(element: HTMLElement, styles: Partial<CSSStyleDeclaration>) {
  Object.assign(element.style, styles);
}

function createElement<K extends keyof HTMLElementTagNameMap>(tag: K, options: { text?: string; id?: string; styles?: Partial<CSSStyleDeclaration> } = {}) {
  const element = document.createElement(tag);
  if (options.id) element.id = options.id;
  if (options.text) element.textContent = options.text;
  if (options.styles) setStyles(element, options.styles);
  return element;
}

function ensureFab() {
  let fab = document.getElementById(FAB_ID) as HTMLButtonElement | null;
  if (fab) return fab;

  fab = createElement("button", { id: FAB_ID }) as HTMLButtonElement;
  fab.setAttribute("aria-label", "Scan this Gmail draft with ComplyLens");
  fab.textContent = "CL";
  setStyles(fab, {
    position: "fixed",
    zIndex: "2147483647",
    width: "46px",
    height: "46px",
    border: "0",
    borderRadius: "999px",
    background: "linear-gradient(135deg,#1e3a8a,#6366f1 55%,#22c55e)",
    color: "#fff",
    font: "800 12px 'Geist', Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
    letterSpacing: "0.06em",
    boxShadow: "0 18px 40px rgba(79,70,229,.28)",
    cursor: "pointer",
    display: "none"
  });
  fab.addEventListener("click", () => togglePanel());
  document.body.appendChild(fab);
  return fab;
}

function ensureTooltip() {
  let tooltip = document.getElementById(TOOLTIP_ID);
  if (tooltip) return tooltip;

  // Render a persistent side panel instead of a small tooltip over the compose box.
  tooltip = createElement("aside", { id: TOOLTIP_ID });
  setStyles(tooltip, {
    position: "fixed",
    zIndex: "2147483647",
    width: "360px",
    top: "72px",
    left: "16px",
    height: "calc(100vh - 96px)",
    padding: "14px",
    border: "1px solid rgba(148,163,184,.14)",
    borderRadius: "12px",
    background: "linear-gradient(160deg, rgba(255,255,255,.98), rgba(248,250,252,.96))",
    color: "#0f172a",
    font: "13px 'Geist', Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
    boxShadow: "0 20px 46px rgba(15,23,42,.12)",
    backdropFilter: "blur(6px)",
    display: "none",
    overflowY: "auto",
    maxHeight: "calc(100vh - 32px)"
  });
  document.body.appendChild(tooltip);
  return tooltip;
}

function hideTooltip() {
  ensureTooltip().style.display = "none";
}

function togglePanel() {
  const panel = ensureTooltip();
  if (panel.style.display === "block") {
    panel.style.display = "none";
  } else {
    panel.style.display = "block";
    positionTooltip();
    // Refresh scan when opening the panel
    void scanDraft();
  }
}

function updateHighlights() {
  if (!('highlights' in CSS)) return;
  
  const compose = getCompose();
  if (!compose || !latestReport || !latestReport.violations.length) {
    CSS.highlights.delete('complylens-violations');
    return;
  }

  const ranges: Range[] = [];
  for (const top of latestReport.violations) {
    if (isSubjectViolation(top) || !top.quote.trim()) continue;
    const quote = top.quote.trim();
    const walker = document.createTreeWalker(compose, NodeFilter.SHOW_TEXT);
    let node: Node | null = walker.nextNode();
    while (node) {
      const text = node.textContent ?? "";
      const spans = top.highlights?.length ? top.highlights : [[0, quote.length]];
      for (let index = text.indexOf(quote); index >= 0; index = text.indexOf(quote, index + quote.length)) {
        for (const [start,end] of spans) {
          const range = new Range();
          range.setStart(node, index + start);
          range.setEnd(node, index + end);
          ranges.push(range);
        }
      }
      node = walker.nextNode();
    }
  }

  if (ranges.length > 0) {
    const highlight = new Highlight(...ranges);
    CSS.highlights.set('complylens-violations', highlight);
  } else {
    CSS.highlights.delete('complylens-violations');
  }
}

function positionFab() {
  const fab = ensureFab();
  const anchor = getComposeAnchor();
  if (!anchor) {
    fab.style.display = "none";
    hideTooltip();
    return;
  }

  const rect = anchor.getBoundingClientRect();
  fab.style.display = "grid";
  fab.style.placeItems = "center";
  fab.style.left = `${Math.max(16, rect.right - 56)}px`;
  fab.style.top = `${Math.max(16, rect.bottom - 56)}px`;

  if (ensureTooltip().style.display === "block") {
    positionTooltip();
  }
}

function positionTooltip(_quote?: string, _source: "Subject" | "Body" = "Body") {
  const panel = ensureTooltip();
  const anchor = getComposeAnchor();
  if (!anchor) return;

  const rect = anchor.getBoundingClientRect();
  const rightSpace = Math.max(0, window.innerWidth - rect.right - PANEL_GAP);
  const leftSpace = Math.max(0, rect.left - PANEL_GAP);

  const rightFits = rightSpace >= PANEL_MIN_WIDTH;
  const leftFits = leftSpace >= PANEL_MIN_WIDTH;
  let side: "left" | "right" = "right";

  if (rightFits && !leftFits) {
    side = "right";
  } else if (leftFits && !rightFits) {
    side = "left";
  } else {
    side = rightSpace >= leftSpace ? "right" : "left";
  }

  const available = side === "right" ? rightSpace : leftSpace;
  const width = Math.min(PANEL_MAX_WIDTH, available);

  if (width < 220) {
    setStyles(panel, {left:"8px", top:"10px", width:"min(360px,calc(100vw - 16px))", height:"55vh"});

    return;
  }

  panel.style.width = `${width}px`;
  panel.style.right = "auto";

  const left = side === "right"
    ? rect.right + PANEL_GAP
    : rect.left - PANEL_GAP - width;

  panel.style.left = `${Math.max(8, left)}px`;

  const top = Math.max(16, rect.top);
  const height = Math.max(PANEL_MIN_HEIGHT, window.innerHeight - top - PANEL_GAP);
  panel.style.top = `${top}px`;
  panel.style.height = `${height}px`;
}

function actionButton(label: string, accent = false) {
  const button = createElement("button", { text: label }) as HTMLButtonElement;
  setStyles(button, {
    minHeight: "34px",
    padding: "0 12px",
    border: accent ? "0" : "1px solid rgba(148,163,184,.24)",
    borderRadius: "999px",
    background: accent ? "linear-gradient(135deg,#4f46e5,#6d5dfc)" : "rgba(248,250,252,.94)",
    color: accent ? "#fff" : "#0f172a",
    fontWeight: "800",
    cursor: "pointer"
  });
  return button;
}

function isSubjectViolation(violation: Violation) {
  return Boolean(violation.quote) && latestSubject.includes(violation.quote);
}

function semanticOption(source:string, violation?:Violation) {
  const box = createElement("div");
  setStyles(box,{display:"grid",gap:"8px",marginTop:"8px",whiteSpace:"pre-wrap"});
  const button = actionButton("Rewrite with AI");
  const status = createElement("small");
  const version = generation;
  const owner = draftOwner;
  const current = () => version === generation && owner === getCompose() &&
      latestCombined === getDraftSnapshot().combined;
  const scope = violation ? (violation.highlights?.length ? "this sentence" : "the policy suggestion") : (latestBody ? "the body" : "the subject");
  status.textContent = "Shares "+scope+" with Groq. Use only non-sensitive text.";
  async function run() {
    if (!current()) return;
    button.disabled=true;
    try {
      status.textContent="Rewriting…";
      const proposal = await semanticEdit(source,async text=>
        (await requestBackendViaPort<RewriteResponse>("rewrite",{text,consent:true})).rewrite,violation?.rewrite);
      if (!current()) return;
      status.textContent="AI rewrite · Groq";
      const copy = createElement("span",{text:proposal});
      const apply = actionButton("Apply AI edit",true);
      apply.onclick=async event=>{
        if (!event.isTrusted) return;
        if (!current()) { status.textContent="Draft changed. Rescan first."; return; }
        const subject = violation ? isSubjectViolation(violation) : !latestBody;
        const quote = violation?.quote ?? source;
        const ok = subject ? setSubjectText(latestSubject.replace(quote,()=>proposal))
          : replaceQuoteInCompose(quote,proposal);
        if (ok) await scanDraft();
        else status.textContent="Cannot replace formatted text safely. Please edit manually.";
      };
      box.replaceChildren(status,copy,apply);
    } catch (error) {
      status.textContent=editError(error);
    } finally { button.disabled=false; }
  }
  button.onclick=event=>{if (event.isTrusted) void run();};
  box.append(button,status);
  return box;
}

function violationCard(violation: Violation) {
  const wrap = createElement("div");
  setStyles(wrap, { display: "grid", gap: "10px" });

  const policyRef = createElement("div");
  setStyles(policyRef, {
    padding: "10px",
    borderRadius: "14px",
    background: "rgba(251,191,36,.14)",
    color: "#92400e"
  });
  const policyTitle = createElement("strong", { text: violation.highlights?.length ? "Flagged wording" : "Policy reference" });
  setStyles(policyTitle, { display: "block", marginBottom: "4px" });
  const source = isSubjectViolation(violation) ? "Subject" : "Body";
  const fullPolicyString = violation.violatedPolicy || `${violation.policyName} - ${violation.policySection}`;
  const policyText = createElement("span", { text: `${fullPolicyString} | ${source}` });
  policyRef.append(policyTitle, policyText);
  for (const [start, end] of violation.highlights ?? []) {
    const term = createElement("mark", {text: violation.quote.slice(start, end)});
    setStyles(term, {display:"inline-block", marginLeft:"6px", padding:"2px 5px", background:"#fde68a", color:"#78350f"});
    policyRef.append(term);
  }

  const why = createElement("div");
  setStyles(why, { padding: "10px", borderRadius: "14px", background: "rgba(248,250,252,.96)" });
  const whyTitle = createElement("strong", { text: "Why this matters" });
  setStyles(whyTitle, { display: "block", marginBottom: "4px" });
  const whyText = createElement("span", { text: violation.explanation });
  setStyles(whyText, { color: "#475569", lineHeight: "1.5" });
  why.append(whyTitle, whyText);

  const rewrite = createElement("div");
  setStyles(rewrite, {
    padding: "10px",
    borderRadius: "14px",
    background: "rgba(236,253,245,.9)",
    color: "#047857"
  });
  const rewriteTitle = createElement("strong", { text: violation.polishedOnDevice ? "Suggested rewrite · On-device AI" : "Suggested rewrite" });
  setStyles(rewriteTitle, { display: "block", marginBottom: "4px" });
  const rewriteText = createElement("span", { text: violation.rewrite });
  setStyles(rewriteText, { lineHeight: "1.5" });
  rewrite.append(rewriteTitle, rewriteText);

  const actions = createElement("div");
  setStyles(actions, { display: "flex", gap: "8px", flexWrap: "wrap" });

  const apply = actionButton("Apply rewrite", true);
  apply.addEventListener("click", () => void applyViolationRewrite(violation));

  const rescan = actionButton("Rescan");
  rescan.addEventListener("click", () => void scanDraft());

  const dismiss = actionButton("Hide");
  dismiss.addEventListener("click", () => hideTooltip());

  actions.append(apply, rescan, dismiss);
  wrap.append(policyRef, why, rewrite, actions);
  if (latestReport && latestReport.status !== "blocked" &&
      !latestReport.violations.some(other=>other.id!==violation.id && other.quote===violation.quote))
    wrap.append(semanticOption(violation.highlights?.length ? violation.quote : violation.rewrite,violation));
  return wrap;
}

function renderTooltip(state: "ready" | "loading" | "error", message = "", preview = false) {
  const tooltip = ensureTooltip();
  tooltip.replaceChildren();

  const header = createElement("div");
  setStyles(header, {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "10px",
    marginBottom: "10px"
  });

  const title = createElement("strong", { text: "ComplyLens" });
  setStyles(title, { fontSize: "14px", letterSpacing: "0.02em" });
  const close = actionButton("Close");
  close.addEventListener("click", hideTooltip);
  header.append(title, close);

  if (latestReport) {
    const score = createElement("span", { text: `${latestReport.score}%` });
    setStyles(score, {
      padding: "4px 8px",
      borderRadius: "999px",
      background: latestReport.flaggedSections ? "rgba(251,191,36,.2)" : "rgba(16,185,129,.16)",
      color: latestReport.flaggedSections ? "#92400e" : "#047857",
      fontWeight: "800"
    });
    header.append(score);
  }
  tooltip.append(header);

  const meta = createElement("div");
  setStyles(meta, {
    display: "grid",
    gap: "6px",
    marginBottom: "10px",
    padding: "10px",
    borderRadius: "14px",
    border: "1px solid rgba(148,163,184,.16)",
    background: "rgba(248,250,252,.8)"
  });
  const subjectLine = createElement("div", { text: `Subject: ${latestSubject || "No subject yet"}` });
  setStyles(subjectLine, { fontWeight: "700", color: "#1f2937" });
  const bodyMeta = createElement("div", { text: `Body: ${latestBody ? `${latestBody.split(/\s+/).filter(Boolean).length} words` : "empty"}` });
  setStyles(bodyMeta, { color: "#64748b" });
  meta.append(subjectLine, bodyMeta);
  if (state === "ready") {
    const saved = createElement("small", { text: preview
      ? "Live preview · Rescan to save a summary"
      : "Scan summary saved to your workspace" });
    setStyles(saved, { color: "#475569", fontSize: "12px" });
    meta.append(saved);
  }
  tooltip.append(meta);

  if (state === "loading") {
    const loading = createElement("p", { text: "Scanning this draft..." });
    setStyles(loading, { margin: "0", color: "#64748b", lineHeight: "1.5" });
    tooltip.append(loading);
    tooltip.style.display = "block";
    positionTooltip();
    ensureTooltip().scrollTop = 0;
    return;
  }

  if (state === "error") {
    const error = createElement("p", { text: message });
    setStyles(error, { margin: "0", color: "#991b1b", lineHeight: "1.5" });
    tooltip.append(error);
    tooltip.style.display = "block";
    positionTooltip();
    ensureTooltip().scrollTop = 0;
    return;
  }

  if (!latestReport?.violations.length) {
    const ok = createElement("p", { text: latestReport?.summary ?? "No policy issues found." });
    setStyles(ok, { margin: "0", color: "#047857", lineHeight: "1.5" });
    tooltip.append(ok);
    if (latestReport && latestCombined) {
      const target = latestBody || latestSubject;
      if (target.length <= 1200) tooltip.append(semanticOption(target));
      else tooltip.append(createElement("small",{text:"Use the website to select a shorter passage for an AI rewrite."}));
    }
    tooltip.style.display = "block";
    positionTooltip();
    ensureTooltip().scrollTop = 0;
    return;
  }

  const cardsContainer = createElement("div");
  setStyles(cardsContainer, {
    display: "flex",
    flexDirection: "column",
    gap: "12px",
    maxHeight: "360px",
    overflowY: "auto",
    paddingRight: "4px"
  });

  for (const violation of latestReport.violations) cardsContainer.append(violationCard(violation));
  tooltip.append(cardsContainer);
  tooltip.style.display = "block";
  positionTooltip(latestReport.violations[0]?.quote, isSubjectViolation(latestReport.violations[0]) ? "Subject" : "Body");
  ensureTooltip().scrollTop = 0;
}

async function applyViolationRewrite(violation: Violation) {
  if (getCompose() !== draftOwner || latestCombined !== getDraftSnapshot().combined ||
      !latestReport?.violations.includes(violation)) {
    renderTooltip("error", "Draft changed. Scan it again.");
    return false;
  }
  const ok = isSubjectViolation(violation)
    ? setSubjectText(applyRewrite(latestSubject, violation))
    : replaceQuoteInCompose(violation.quote, violation.rewrite);
  if (!ok) {
    renderTooltip("error", "Cannot safely replace this formatted text. Please edit it manually.");
    return false;
  }
  await scanDraft();
  return true;
}

async function scanDraft(preview = false) {
  clearTimeout(liveScanTimer);
  const id = ++generation;
  draftOwner = getCompose();
  const snapshot = getDraftSnapshot();
  setLatestSnapshot(snapshot);
  latestReport = null;
  lastError = "";
  updateHighlights();
  if (!snapshot.combined) {
    lastError = "Open a Gmail compose window and enter draft text first.";
    renderTooltip("error", lastError);
    return;
  }
  renderTooltip("loading");
  try {
    const report = await analyzeDraft(snapshot.combined, preview);
    if (id !== generation || getCompose() !== draftOwner || snapshot.combined !== getDraftSnapshot().combined) return;
    latestReport = report;
    updateHighlights();
    renderTooltip("ready", "", preview);
  } catch (error) {
    if (id !== generation) return;
    lastError = error instanceof Error ? error.message.slice(0, 150) : "Scan unavailable.";
    renderTooltip("error", lastError);
  }
}

initialize();
