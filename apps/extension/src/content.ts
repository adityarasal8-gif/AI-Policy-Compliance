/// <reference types="vite/client" />
import { indexBody } from "./editor";
import panelCss from "./panel.css?inline";
import { applyRewrite, editError, semanticEdit, type ComplianceReport, type RewriteResponse, type Violation } from "@complylens/shared";

const FAB_ID = "complylens-fab";
const TOOLTIP_ID = "complylens-tooltip";

const AUTO_SCAN_IDLE_MS = 900;
const PANEL_MIN_WIDTH = 260;
const PANEL_MAX_WIDTH = 346;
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
      void applyViolationRewrite(violation).then(ok => sendResponse({ok,error:lastError}));
      return true;
    }
    return false;
  });
}

function injectStyles() {
  if (document.getElementById("complylens-styles")) return;
  const style = document.createElement("style");
  style.id = "complylens-styles";
  style.textContent = panelCss;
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
  document.execCommand("insertText", false, text);
  return subject.value === text;
}

function getComposeText() {
  return getCompose()?.innerText ?? "";
}

function replaceQuoteInCompose(quote: string, rewrite: string) {
  const compose = getCompose();
  return !!compose && indexBody(compose).replace(quote,rewrite);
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
  fab.title = "Check draft with ComplyLens";
  fab.type = "button";
  fab.append(icon("brand"));
  fab.setAttribute("aria-controls",TOOLTIP_ID);
  fab.setAttribute("aria-expanded","false");
  fab.style.display="none";
  fab.addEventListener("click", () => togglePanel());
  document.body.appendChild(fab);
  return fab;
}

function ensureTooltip() {
  let tooltip = document.getElementById(TOOLTIP_ID);
  if (tooltip) return tooltip;

  tooltip = createElement("aside", { id: TOOLTIP_ID });
  tooltip.setAttribute("aria-label","ComplyLens draft review");
  tooltip.style.display="none";
  tooltip.addEventListener("keydown",event=>{
    if (event.key==="Escape") {
      event.stopPropagation();
      hideTooltip();
      ensureFab().focus();
    }
  });
  document.body.appendChild(tooltip);
  return tooltip;
}

function hideTooltip() {
  ensureTooltip().style.display = "none";
  ensureFab().setAttribute("aria-expanded","false");
}

function togglePanel() {
  const panel = ensureTooltip();
  if (panel.style.display === "flex") {
    hideTooltip();
  } else {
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

  const body = indexBody(compose);
  const ranges = latestReport.violations.flatMap(v =>
    isSubjectViolation(v) ? [] : body.highlights(v.quote,v.highlights ?? []));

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
  fab.style.left = `${Math.max(16, Math.min(innerWidth - 42,rect.right - 46))}px`;
  fab.style.top = `${Math.max(16, Math.min(innerHeight - 42,rect.bottom - 88))}px`;

  if (ensureTooltip().style.display === "flex") {
    positionTooltip();
  }
}

function positionTooltip() {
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

  const floating = width < PANEL_MIN_WIDTH;
  const top = floating ? 8 : Math.max(8, Math.min(rect.top,innerHeight-380));
  const left = floating ? 8 : side === "right" ? rect.right + PANEL_GAP : rect.left - PANEL_GAP - width;
  setStyles(panel, {
    width: floating ? "min(346px,calc(100vw - 16px))" : width+"px",
    left: Math.max(8,left)+"px", top:top+"px",
    maxHeight: floating ? "min(65vh,480px)" : (innerHeight-top-10)+"px"
  });
}

const symbols = {
  brand:"M20.5 20.5 26.5 26.5 M23 14A9 9 0 1 1 5 14A9 9 0 1 1 23 14",
  close:"M6 6l12 12M18 6 6 18",
  refresh:"M20 5v6h-6 M20 11a8 8 0 1 0-.6 5",
  check:"m5 12 4 4 10-10",
  sparkle:"m10 4 2.1 6L18 12l-5.9 2L10 20l-2.1-6L2 12l5.9-2Z M19 2v6m-3-3h6"
};

function icon(name:keyof typeof symbols) {
  const ns="http://www.w3.org/2000/svg";
  const svg=document.createElementNS(ns,"svg");
  const brand=name==="brand";
  svg.setAttribute("viewBox",brand?"0 0 32 32":"0 0 24 24");
  svg.setAttribute("aria-hidden","true");
  svg.setAttribute("class",brand?"cl-logo":"cl-icon");
  svg.setAttribute("fill","none");
  svg.setAttribute("stroke-linecap","round");
  svg.setAttribute("stroke-linejoin","round");
  svg.setAttribute("stroke-width",brand?"2.6":"1.8");
  function draw(d:string,color:string) {
    const path=document.createElementNS(ns,"path");
    path.setAttribute("d",d);
    path.setAttribute("stroke",color);
    svg.append(path);
  }
  draw(symbols[name],brand?"white":"currentColor");
  if (brand) draw("m10.2 14 2.6 2.6 5-5.3","#79f5d6");
  return svg;
}

function actionButton(label:string,symbol?:keyof typeof symbols,primary=false) {
  const button=createElement("button",{text:label});
  button.type="button";
  if (symbol) button.prepend(icon(symbol));
  if (primary) button.className="cl-primary";
  return button;
}

function isSubjectViolation(violation: Violation) {
  return Boolean(violation.quote) && latestSubject.includes(violation.quote);
}

function currentDraft() {
  const current=getDraftSnapshot();
  return getCompose()===draftOwner && latestSubject===current.subject && latestBody===current.body;
}

function showSuggestion(text:string,label:string) {
  const box=createElement("div");
  box.className="cl-proposal";
  box.append(createElement("strong",{text:label}),createElement("div",{text}));
  return box;
}

function editControls(violation?:Violation) {
  const container=createElement("div");
  const actions=createElement("div");
  actions.className="cl-actions";
  const note=createElement("small");
  note.setAttribute("role","status");
  const version=generation;
  const current=()=>version===generation && currentDraft();
  const scope=violation ? (violation.highlights?.length?"this sentence":"the policy suggestion") :
    latestBody ? "the body" : "the subject";
  const source=violation ? (violation.highlights?.length ? violation.quote : violation.rewrite) :
    latestBody || latestSubject;
  const allowed=latestReport && latestReport.status!=="blocked" && source.length<=1200 &&
    !latestReport.violations.some(other=>other.id!==violation?.id && other.quote===violation?.quote);
  const ai=actionButton("Rewrite with AI","sparkle");
  const copy=actionButton("Copy text");
  const apply=actionButton("Apply rewrite","check",true);
  const back=actionButton("Back");
  let proposal="";

  function render() {
    actions.replaceChildren();
    note.textContent="";
    if (proposal) {
      apply.lastChild!.textContent="Apply AI edit";
      actions.append(apply,back);
    } else {
      apply.lastChild!.textContent="Apply rewrite";
      if (violation) actions.append(apply);
      if (allowed) {
        actions.append(ai);
        note.textContent="AI shares "+scope+" with Groq. Avoid sensitive text.";
      } else if (!violation) note.textContent="Select a shorter passage on the website for AI editing.";
    }
    container.replaceChildren();
    const text=proposal || violation?.rewrite;
    if (text) container.append(showSuggestion(text,proposal?"AI rewrite · Groq":"Suggested rewrite"));
    container.append(actions,note);
  }

  back.onclick=()=>{proposal="";render();};
  ai.onclick=async event=>{
    if (!event.isTrusted || !current()) return;
    ai.disabled=true;
    note.textContent="Rewriting…";
    try {
      const next=await semanticEdit(source,async text=>
        (await requestBackendViaPort<RewriteResponse>("rewrite",{text,consent:true})).rewrite,violation?.rewrite);
      if (!current()) return;
      proposal=next;
      render();
    } catch(error) {
      note.textContent=editError(error);
    } finally { ai.disabled=false; }
  };
  copy.onclick=async event=>{
    if (!event.isTrusted) return;
    try {
      await navigator.clipboard.writeText(proposal || violation!.rewrite);
      note.textContent="Copied. Paste where you want the change.";
    } catch { note.textContent="Select the suggested text above to copy it."; }
  };
  apply.onclick=async event=>{
    if (!event.isTrusted) return;
    if (!current()) {renderTooltip("error","Draft changed. Scan it again.");return;}
    const ok=await applyViolationRewrite(violation,proposal || violation?.rewrite);
    if (!ok && current()) {
      note.textContent=lastError;
      actions.replaceChildren(copy);
    }
  };
  render();
  return container;
}

function violationCard(violation:Violation) {
  const wrap=createElement("article");
  const source=isSubjectViolation(violation)?"Subject":"Body";
  const heading=createElement("div");
  heading.className="cl-finding";
  heading.append(createElement("strong",{text:violation.highlights?.length?"Flagged wording":"Policy reference"}));
  for (const [start,end] of violation.highlights??[]) {
    heading.append(createElement("mark",{text:violation.quote.slice(start,end)}));
  }
  const details=createElement("details");
  const policy=violation.violatedPolicy || violation.policyName+" · "+violation.policySection;
  details.append(createElement("summary",{text:violation.policyName+" | "+source}),
    createElement("p",{text:policy}),createElement("p",{text:violation.ruleText}));
  wrap.append(heading,createElement("p",{text:violation.explanation}),details,editControls(violation));
  return wrap;
}

function renderTooltip(state:"ready"|"loading"|"error",message="",preview=false) {
  const panel=ensureTooltip();
  const header=createElement("header");
  header.append(icon("brand"),createElement("strong",{text:"ComplyLens"}));
  if (state==="ready" && latestReport) {
    const score=createElement("span",{text:latestReport.score+"%"});
    score.className="cl-score "+latestReport.status;
    score.title="Compliance score";
    header.append(score);
  }
  const close=actionButton("","close");
  close.title="Close";
  close.setAttribute("aria-label","Close");
  close.onclick=hideTooltip;
  header.append(close);
  panel.replaceChildren(header);
  const body=createElement("section");
  panel.append(body);
  if (state==="ready" && latestReport) {
    if (latestReport.violations.length) {
      for (const violation of latestReport.violations) body.append(violationCard(violation));
    } else {
      const ok=createElement("article");
      ok.append(createElement("strong",{text:"No issues found"}),createElement("p",{text:latestReport.summary}),editControls());
      body.append(ok);
    }
  } else {
    const status=createElement("p",{text:state==="loading"?"Checking draft…":message});
    status.setAttribute("role",state==="loading"?"status":"alert");
    body.append(status);
  }
  if (state!=="loading") {
    const footer=createElement("footer");
    if (state==="ready") {
      footer.append(createElement("small",{text:preview?"Live preview · Rescan to save a summary":"Scan summary saved to your workspace"}));
    }
    const rescan=actionButton("Rescan","refresh");
    rescan.onclick=()=>void scanDraft();
    footer.append(rescan);
    panel.append(footer);
  }
  panel.style.display="flex";
  ensureFab().setAttribute("aria-expanded","true");
  positionTooltip();
}

async function applyViolationRewrite(violation?:Violation, rewrite=violation?.rewrite) {
  if (!rewrite || !currentDraft() || !latestReport || (violation && !latestReport.violations.includes(violation))) {
    lastError="Draft changed. Scan it again.";
    renderTooltip("error",lastError);
    return false;
  }
  const subject=violation ? isSubjectViolation(violation) : !latestBody;
  const quote=violation?.quote ?? (latestBody || latestSubject);
  const ok=subject
    ? setSubjectText(getSubjectText().replace(quote,()=>rewrite))
    : replaceQuoteInCompose(quote,rewrite);
  if (!ok) {
    lastError="This passage includes a protected element or no longer matches. Copy the suggestion or rescan.";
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
    if (id !== generation || !currentDraft()) return;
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
