// Run explicitly with a disposable synthetic Firebase user. No email is sent.
import { chromium } from "@playwright/test";
import { loadEnv } from "vite";
import { randomUUID } from "node:crypto";
import { resolve, dirname } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import assert from "node:assert/strict";
const site = "https://capgemini-buildathon.web.app";
const api = "https://complylens-ai-api.onrender.com";
const apiKey = loadEnv("production","apps/web").VITE_FIREBASE_API_KEY;
const folder = resolve("dist/extension");
const observation = "you seeing this idiot doing whatever the hell he wants";
const improved = "Have you noticed that he is doing whatever he wants?";
const restart = process.argv.includes("--restart");
const profile = await mkdtemp(resolve(tmpdir(),"complylens-smoke-"));
const launch = () => chromium.launchPersistentContext(profile, {
  channel:"chromium", headless:true, args:["--disable-extensions-except="+folder,"--load-extension="+folder]
});
let ctx = await launch();
const auth = async (method, data) => {
  const response = await ctx.request.post("https://identitytoolkit.googleapis.com/v1/accounts:"+method+"?key="+apiKey, {data, maxRetries: method === "delete" ? 3 : 0});
  if (!response.ok()) throw Error(method+" "+(await response.json()).error.message);
  return response.json();
};
const email = "complylens-test-"+randomUUID()+"@example.com";
const password = randomUUID();
let identity;
try {
  const health = await ctx.request.get(api+"/health",{timeout:95000});
  console.log("Health", health.status());
  assert.equal(health.status(),200);
  assert.equal((await ctx.request.get(api+"/sessions")).status(),401);
  identity = await auth("signUp",{email,password,returnSecureToken:true});
  const headers = {Authorization:"Bearer "+identity.idToken};
  const me = await ctx.request.get(api+"/me",{headers});
  console.log("Authenticated membership",me.status());
  assert.ok(me.ok());
  assert.equal((await me.json()).storage, "firestore");
  console.log("External analysis enabled", (await me.json()).modelEnabled);
  const root = (await me.json()).workspaceId;
  console.log("Synthetic workspace", root);
  const url = "https://firestore.googleapis.com/v1/projects/capgemini-buildathon/databases/(default)/documents/complylensPrivate/v1/workspaces/"+root;
  for (const h of [{}, headers]) assert.equal((await ctx.request.get(url,{headers:h})).status(),403);
  console.log("Direct client database reads denied");
  assert.equal((await me.json()).policyChunks, 33);
  const policies = await (await ctx.request.get(api+"/policies",{headers})).json();
  assert.equal(policies.filter(p => p.owner === "Baseline" && p.enabled).length, 5);
  const audited = async () => (await (await ctx.request.get(api+"/audit-events",{headers})).json())
    .filter(event => event.title === "Gmail draft analyzed");
  if (process.argv.includes("--published")) {
    for (const [clause, text] of [
      ["1.3", "Transfer customer data without encryption."],
      ["2.2", "Only hire men for this role."],
      ["3.6", "Send internal IP addresses externally."],
      ["4.2", "We promise guaranteed financial returns."],
      ["5.3", "Publish the roadmap externally."]
    ]) {
      const report = await (await ctx.request.post(api+"/analyze", {headers, data:{text,preview:true}})).json();
      assert.ok(report.violations.some(v => v.policySection.startsWith("Policy " + clause)), clause);
    }
    console.log("Verified five starter documents and targeted citations on hosted API");
  }

  let page = await ctx.newPage();
  page.on("pageerror", err => console.log("Page error", err.message.slice(0,100)));
  page.setDefaultTimeout(20000);
  if (!process.argv.includes("--published")) {
    await page.route(site+"/**", route => {
      const path = new URL(route.request().url()).pathname;
      return route.fulfill({path:resolve("dist/web",path.startsWith("/assets/")?path.slice(1):"index.html")});
    });
  }
  await page.goto(site+"/", {waitUntil:"domcontentloaded"});
  await page.getByText("Try suggested rewrite").click();
  await page.getByText("Reset example").click();
  for (const width of [390,1440]) {
    await page.setViewportSize({width,height:850});
    await page.evaluate(() => window.scrollTo({top:0,behavior:"instant"}));
    await page.waitForTimeout(900);
    console.log("Viewport and content",width,await page.evaluate(() => document.documentElement.scrollWidth));
    await page.screenshot({path:"dist/home-"+width+".png"});
  }
  await page.goto(site+"/auth/login",{waitUntil:"domcontentloaded"});
  await page.locator("input[name=email]").fill(email);
  await page.locator("input[name=password]").fill(password);
  await page.locator("button.auth-submit").click();
  await page.getByRole("heading",{name:"Admin Dashboard"}).waitFor();
  async function checkLayout(name) {
    for (const width of [390, 1280]) {
      await page.setViewportSize({width, height: 840});
      await page.evaluate(() => window.scrollTo({top:0,behavior:"instant"}));
      await page.waitForTimeout(250);
      const layout = await page.evaluate(() => ({
        active: document.querySelectorAll(".workspace-sidebar-nav .active").length,
        width: document.documentElement.scrollWidth,
        nested: [...document.querySelectorAll(".workspace-main, .ops-dashboard, .page-panel")]
          .some(el => el.scrollHeight > el.clientHeight && ["auto","scroll"].includes(getComputedStyle(el).overflowY))
      }));
      console.log(name, width, layout);
      await page.screenshot({path:"dist/"+name+"-"+width+".png"});
      assert.equal(layout.width, width);
      assert.equal(layout.active, 1);
      assert.equal(layout.nested, false);
    }
  }
  await checkLayout("overview");
  await page.getByRole("link",{name:"Scan",exact:true}).click();
  await checkLayout("scan");
  await page.locator(".composer-textarea").fill("Please fix this damn report by Friday.");
  await page.locator(".live-check mark").filter({hasText:"damn"}).first().waitFor();
  const flagged = await ctx.request.post(api+"/analyze", {headers, data:{text:"You are an idiot.", preview:true}});
  assert.equal((await flagged.json()).status, "review");
  await page.getByRole("button",{name:"Run Analysis",exact:true}).click();
  const highlight = page.locator(".highlight-preview .inline-flag");
  assert.equal(await highlight.innerText(), "damn");
  await checkLayout("results");
  assert.equal(await page.getByLabel("Editable compliance draft").inputValue(), "Please fix this damn report by Friday.");
  await page.getByRole("button",{name:"Apply suggestion"}).click();
  assert.equal(await page.getByLabel("Editable compliance draft").inputValue(), "Please fix this report by Friday.");
  await page.getByRole("button",{name:"Run Analysis again"}).click();
  await page.getByText("No active violations").waitFor();
  console.log("Web sign-in, live preview, analysis, rewrite and rescan passed");
  await page.getByRole("button",{name:"New scan",exact:true}).click();
  await page.locator(".composer-textarea").fill(observation);
  await page.locator(".live-check").filter({hasText:improved}).waitFor();
  await page.getByRole("button",{name:"Run Analysis",exact:true}).click();
  await page.locator(".rewrite-box").filter({hasText:improved}).waitFor();
  assert.deepEqual(await page.locator(".violation-policy-line mark").allTextContents(), ["idiot", "the hell"]);
  await page.screenshot({path:"dist/sentence-rewrite.png"});
  await page.getByRole("button",{name:"Apply suggestion"}).click();
  assert.equal(await page.getByLabel("Editable compliance draft").inputValue(),improved);
  await page.getByRole("button",{name:"Run Analysis again"}).click();
  await page.getByText("No active violations").waitFor();
  const message = "Hi Maya,\n\n"+observation+"\nPlease reply by Thursday.";
  const direct = await ctx.request.post(api+"/rewrite",{headers,data:{text:message}});
  assert.equal((await direct.json()).rewrite, message.replace(observation,improved));
  console.log("Web sentence, both highlights, rescan and message rewrite passed");
  await page.getByRole("link",{name:"Policies",exact:true}).click();
  await page.locator(".policy-upload-card input").setInputFiles({name:"Test.txt",mimeType:"text/plain",buffer:Buffer.from("Never publish project Falcon.")});
  await page.getByText("Test",{exact:true}).first().waitFor();
  await checkLayout("policies");
  await page.getByRole("link",{name:"Reports",exact:true}).click();
  await page.getByText("High-risk checks",{exact:true}).waitFor();
  await checkLayout("reports");
  await page.getByRole("link",{name:"Audit Trail",exact:true}).click();
  await page.getByText("Document analyzed").first().waitFor();
  await checkLayout("audit");
  await page.getByRole("link",{name:"Settings",exact:true}).click();
  await page.getByRole("heading",{name:"Company profile"}).waitFor();
  await checkLayout("settings");
  await page.getByRole("link",{name:"Appearance"}).click();
  await page.getByRole("button",{name:"amber"}).click();
  await checkLayout("appearance");
  await page.getByRole("link",{name:"Team access"}).click();
  await checkLayout("team");
  await page.getByRole("link",{name:"Gmail",exact:true}).click();
  await checkLayout("gmail-settings");
  await page.getByRole("button",{name:"Create pairing code"}).click();
  const key = await page.getByLabel("Gmail pairing code").inputValue();
  assert.ok(key.startsWith("clx_"));
  console.log("Policies, reports, audit and connection passed");
  let worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent("serviceworker",{timeout:5000});
  let popup = await ctx.newPage();
  await popup.goto("chrome-extension://"+new URL(worker.url()).host+"/popup.html");
  await popup.getByLabel("Pairing code").fill(key);
  await popup.getByText("Pair device",{exact:true}).click();
  await popup.getByText(/Paired\. Open a draft/).waitFor({timeout:95000});
  assert.ok(!(await worker.evaluate(() => chrome.storage.session.get("token"))).token);
  if (restart) {
    const prior = await (await ctx.request.get(api+"/audit-events",{headers})).json();
    const settings = await ctx.request.post(api+"/settings/company",{headers,data:{organizationName:"Persistence test",threshold:.66}});
    assert.ok(settings.ok());
    const invite = await ctx.request.post(api+"/employees",{headers,data:{email:"sample@example.invalid",department:"HR",sendEmail:false}});
    assert.ok(invite.ok());
    await ctx.close();
    console.log("Ready for service restart. Chrome closed.");
    await new Promise(done => setTimeout(done, 125000));
    ctx = await launch();
    const after = await (await ctx.request.get(api+"/me",{headers,timeout:95000})).json();
    assert.equal(after.workspaceName, "Persistence test");
    assert.equal(after.threshold, .66);
    assert.equal((await (await ctx.request.get(api+"/employees",{headers})).json()).length,1);
    const audit = await (await ctx.request.get(api+"/audit-events",{headers})).json();
    assert.ok(prior.length && prior.every(e => audit.some(row=>row.id===e.id)));
    assert.equal((await (await ctx.request.get(api+"/policies/file?policy=Test",{headers})).text()),"Never publish project Falcon.");
    const check = await (await ctx.request.post(api+"/analyze",{headers,data:{text:"I will publish project Falcon.",preview:true}})).json();
    assert.ok(check.violations.some(v=>v.policyName==="Test"));
    console.log("Cold restore of policies, download, retrieval, audit, team and settings passed");
    page = await ctx.newPage();
    await page.goto(site+"/settings#gmail",{waitUntil:"domcontentloaded"});
    await page.getByText(/Paired until/).waitFor({timeout:45000});
    worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent("serviceworker",{timeout:10000});
    popup = await ctx.newPage();
    await popup.goto("chrome-extension://"+new URL(worker.url()).host+"/popup.html");
    await popup.getByText(/Device paired until/).waitFor();
  }
  const gmail = await ctx.newPage();
  await gmail.route("https://mail.google.com/**", r => r.fulfill({path:resolve("apps/extension/test/gmail-simulator.html")}));
  await gmail.goto("https://mail.google.com/mail/u/0/");
  await gmail.locator(".compose-btn").click();
  await gmail.locator("#composeBody").fill("We guarantee delivery.");
  await gmail.locator("#complylens-fab").click();
  await gmail.getByText("Scan summary saved to your workspace").waitFor();
  if (process.argv.includes("--published")) assert.equal((await audited()).length, 1);
  await gmail.getByText("Apply rewrite",{exact:true}).first().click();
  await gmail.locator("#composeBody").filter({hasText:"approved terms"}).waitFor();
  assert.equal(await gmail.locator("#composeSubject").inputValue(), "Partnership proposal - Q2 delivery");
  await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({active:true,currentWindow:true});
    await chrome.storage.session.set({live:true});
    await chrome.tabs.sendMessage(tab.id,{type:"live",enabled:true});
  });
  await gmail.locator("#composeSubject").fill("We guarantee delivery.");
  await gmail.locator("#complylens-tooltip").filter({hasText:"| Subject"}).waitFor();
  await gmail.getByText("Apply rewrite",{exact:true}).first().click();
  assert.ok((await gmail.locator("#composeSubject").inputValue()).includes("approved terms"));
  await gmail.locator("#composeBody").fill("My password is synthetic.");
  await gmail.locator("#complylens-tooltip").filter({hasText:"Policy 3.1"}).waitFor();
  await gmail.locator("#composeBody").fill("Please fix this f**king report.");
  await gmail.locator("#complylens-tooltip mark").filter({hasText:"f**king"}).waitFor();
  assert.equal(await gmail.locator("#composeBody").innerText(), "Please fix this f**king report.");
  await gmail.getByText("Apply rewrite",{exact:true}).first().click();
  await gmail.locator("#composeBody").filter({hasText:"Please fix this report."}).waitFor();
  if (process.argv.includes("--published")) {
    await gmail.getByText("Scan summary saved to your workspace").waitFor();
    const before = (await audited()).length;
    await gmail.locator("#composeBody").fill("get this shit done immediately");
    await gmail.locator("#complylens-tooltip").filter({hasText:"Please complete this task right away."}).waitFor();
    await gmail.getByText(/Live preview · Rescan/).waitFor();
    assert.equal((await audited()).length, before);
    await gmail.getByText("Rescan",{exact:true}).first().click();
    await gmail.getByText("Scan summary saved to your workspace").waitFor();
    const events = await audited();
    assert.equal(events.length, before + 1);
    assert.match(events[0].detail, /1 issue found, score 78/);
    assert.ok(!JSON.stringify(events).includes("shit"));
    await gmail.getByText("Apply rewrite",{exact:true}).first().click();
    await gmail.getByText("Scan summary saved to your workspace").waitFor();
    assert.equal(await gmail.locator("#composeBody").innerText(), "Please complete this task right away.");
    assert.equal((await audited()).length, before + 2);
    await gmail.locator("#composeBody").fill("This is bullshit. Please review by Friday.");
    await gmail.locator("#complylens-tooltip").filter({hasText:"I have concerns about this."}).waitFor();
    assert.equal(await gmail.locator("#composeBody").innerText(), "This is bullshit. Please review by Friday.");
    await gmail.getByText("Apply rewrite",{exact:true}).first().click();
    await gmail.locator("#composeBody").filter({hasText:"I have concerns about this. Please review by Friday."}).waitFor();
  }
  if (process.argv.includes("--published")) {
    const draft = "Hi Maya,\n"+observation+"\nPlease reply by Thursday.";
    await gmail.locator("#composeBody").fill(draft);
    const card = gmail.locator("#complylens-tooltip").filter({hasText:improved});
    await card.waitFor();
    assert.deepEqual(await card.locator("mark").allTextContents(), ["idiot","the hell"]);
    await card.getByText("Apply rewrite",{exact:true}).first().scrollIntoViewIfNeeded();
    await gmail.screenshot({path:"dist/gmail-sentence-rewrite.png"});
    await card.getByText("Apply rewrite",{exact:true}).first().click();
    await gmail.getByText("Scan summary saved to your workspace").waitFor();
    assert.equal(await gmail.locator("#composeBody").innerText(),draft.replace(observation,improved));
    await gmail.locator("#composeSubject").fill(observation);
    await card.filter({hasText:"| Subject"}).waitFor();
    await card.getByText("Apply rewrite",{exact:true}).first().click();
    assert.equal(await gmail.locator("#composeSubject").inputValue(),improved);
    await gmail.getByText("Scan summary saved to your workspace").waitFor({timeout:45000});
    console.log("Gmail sentence in subject and body, surrounding text preserved");
  }
  console.log("Gmail simulator with unpacked MV3 extension and deployed API passed");
  const revocation = page.waitForResponse(r => r.request().method() === "DELETE" && r.url() === api+"/extension/connect", {timeout:95000});
  await page.getByRole("button",{name:"Revoke connection"}).click();
  assert.equal((await revocation).status(),200);
  await page.getByText("Connection revoked.").waitFor();
  await gmail.locator("#composeBody").fill("Revoked device test.");
  await gmail.locator("#complylens-tooltip").filter({hasText:/Reconnect Gmail/i}).waitFor();
  if (process.argv.includes("--published")) {
    await page.getByRole("link",{name:"Audit Trail",exact:true}).click();
    await page.getByLabel("Source").selectOption("gmail");
    await page.getByText("Gmail draft analyzed").first().waitFor();
    assert.equal(await page.getByText("Document analyzed").count(),0);
    await checkLayout("gmail-audit");
    await page.getByRole("button",{name:"Mark reviewed"}).first().click();
    await page.locator(".log-status[data-state=reviewed]").first().waitFor();
    console.log("Gmail live privacy, manual audit, rewrite rescan and review passed");
  }
} finally {
  try {
    if (identity) {
      const fresh = await auth("signInWithPassword",{email,password,returnSecureToken:true});
      assert.equal(fresh.localId,identity.localId);
      await auth("delete",{idToken:fresh.idToken});
      console.log("Synthetic account removed");
    }
  } finally {
    await ctx.close();
    const owned = await realpath(profile);
    if (dirname(owned) === await realpath(tmpdir()) && owned === await realpath(profile) && owned.includes("complylens-smoke-"))
      await rm(owned, {recursive:true,force:true,maxRetries:4});
  }
}
