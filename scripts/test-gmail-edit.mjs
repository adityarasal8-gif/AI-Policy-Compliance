// Build the extension first. No account, provider request or real inbox is used.
import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
import { resolve } from "node:path";

const browser = await chromium.launch({channel:"chromium",headless:true});
try {
  const page = await browser.newPage({viewport:{width:1280,height:720}});
  page.setDefaultTimeout(4000);
  await page.route("**/*",route=>route.request().isNavigationRequest()
    ? route.fulfill({path:resolve("apps/extension/test/gmail-simulator.html")}) : route.abort());
  await page.goto("https://mail.google.com/");
  await page.evaluate(()=>{
    let reports = 0;
    window.chrome.runtime = {
      onMessage:{addListener(){}},
      connect(){
        let reply;
        return {
          onDisconnect:{addListener(){},removeListener(){}},
          onMessage:{addListener(cb){reply=cb},removeListener(){}},disconnect(){},
          postMessage({type,payload,requestId}){
            const violations=[];
            const quote=payload.text.split(/\n/).find(t=>t.replace(/\u200B/g,"").includes("idiot"));
            if (quote) {
              const start=quote.indexOf("idiot");
              violations.push({id:"tone",quote,severity:"medium",highlights:[[start,start+5]],
                policyName:"HR Ethics Policy",policySection:"Professional Conduct Standards",
                explanation:"This wording may sound insulting or disrespectful. Consider a more professional alternative.",
                rewrite:quote.startsWith("Ask ") ? "Ask your manager." : "Let’s see what your friend has been up to lately."});
            }
            const json=type==="rewrite" ? {rewrite:"Let’s see what your friend is up to these days."} :
              {id:++reports,score:violations.length?78:100,flaggedSections:violations.length,
               status:violations.length?"review":"ready",violations,summary:"No policy issues found."};
            setTimeout(()=>reply({ok:true,requestId,json}),5);
          }
        };
      }
    };
  });
  await page.addScriptTag({path:resolve("dist/extension/content.js")});
  await page.locator(".compose-btn").click();
  const editor=page.locator("#composeBody");
  const subject=page.locator("#composeSubject");
  await subject.fill("");
  const fab=page.locator("#complylens-fab");
  const panel=page.locator("#complylens-tooltip");
  const action=name=>panel.getByRole("button",{name,exact:true});
  async function scan(body) {
    await editor.evaluate((el,body)=>{
      el.innerHTML=body;
      el.focus();
      el.dispatchEvent(new InputEvent("input",{bubbles:true}));
    },body);
    await fab.click();
    await action("Apply rewrite").waitFor();
  }
  const sentence="let's see what this idiot friend of yours is up to these days";
  const expected="Let’s see what your friend has been up to lately.";
  const formatted="<div>hi lola,</div><div>let's see what this <span>id<b>io</b>t</span>&nbsp;friend of yours is up to these days</div>";
  const tail='<div class="gmail_signature"><a href="https://example.org">Lola</a></div>';
  await scan(formatted);
  await action("Apply rewrite").click();
  assert.equal(await editor.innerText(),"hi lola,\n"+expected);
  await editor.press("Control+z");
  assert.equal((await editor.innerText()).replace(/\u00a0/g," "),"hi lola,\n"+sentence);
  console.log("Split formatting, NBSP, greeting and native undo passed");
  await scan(formatted+tail);
  assert.equal(await page.evaluate(()=>[...CSS.highlights.get("complylens-violations")].map(r=>r.toString()).join("")),"idiot");
  await panel.screenshot({path:"dist/gmail-panel.png"});
  await page.screenshot({path:"dist/gmail-formatted-before.png"});
  await action("Rewrite with AI").click();
  await action("Apply AI edit").click();
  assert.equal(await editor.innerText(),"hi lola,\nLet’s see what your friend is up to these days.\nLola");
  assert.equal(await editor.locator(".gmail_signature a").getAttribute("href"),"https://example.org");
  await panel.getByText("No policy issues found.").waitFor();
  await page.screenshot({path:"dist/gmail-formatted-after.png"});
  console.log("Highlight, AI rewrite, signature link and rescan passed");
  await scan("<b>Hi Lola,</b><br>"+sentence+"<br><i>Regards</i>");
  await action("Apply rewrite").click();
  assert.equal(await editor.innerText(),"Hi Lola,\n"+expected+"\nRegards");
  assert.equal(await editor.locator("i").innerText(),"Regards");
  await scan('Ask your <span>idiot</span> <a href="https://example.org">manager.</a>');
  await action("Apply rewrite").click();
  assert.equal((await editor.innerText()).replace(/\u00a0/g," "),"Ask your manager.");
  assert.equal(await editor.locator("a").innerText(),"manager.");
  await scan('<span class="gmail_quote">'+sentence+'</span>');
  await action("Apply rewrite").click();
  await action("Copy text").waitFor();
  assert.equal(await editor.innerText(),sentence);
  console.log("Unchanged inline links and protected replies passed");
  await subject.fill(sentence);
  await scan("No change here.");
  await action("Apply rewrite").click();
  assert.equal(await subject.inputValue(),expected);
  assert.equal(await editor.innerText(),"No change here.");
  await subject.fill("");
  await scan(formatted);
  await editor.evaluate(el=>{el.textContent="Draft changed";});
  await action("Apply rewrite").click();
  assert.equal(await editor.innerText(),"Draft changed");
  console.log("Line breaks, subject-only changes and stale draft protection passed");
  await page.setViewportSize({width:390,height:580});
  await scan(formatted);
  const rect=await panel.boundingBox();
  assert.ok(rect.x>=0 && rect.y>=0 && rect.x+rect.width<=390 && rect.y+rect.height<=580);
  await action("Apply rewrite").click();
  assert.equal(await editor.innerText(),"hi lola,\n"+expected);
  console.log("Narrow layout passed");
} finally {await browser.close();}
