// Run with node --experimental-strip-types scripts/test-polish.mjs. No network or downloads.
import assert from "node:assert/strict";
import { polishTone } from "../packages/shared/src/polish.ts";

const base = {status:"review", violations:[{
  id:"tone", quote:"This idiot didn't email Maya.", highlights:[[5,10]],
  rewrite:"I am concerned this person didn't email Maya."
}]};
let called = 0, closed = 0;
let answer = "This person didn't email Maya!";
const original = globalThis.LanguageModel;
try {
  globalThis.LanguageModel = {
    availability:async () => "downloadable",
    async create() {
      called++;
      return {
        async prompt(json) {
          assert.equal(json, JSON.stringify({sentence:base.violations[0].rewrite}));
          if (answer === "timeout") throw new Error("unavailable");
          return answer;
        },
        destroy(){ closed++; }
      };
    }
  };
  assert.equal(await polishTone(base),base);
  assert.equal(called,0);
  globalThis.LanguageModel.availability = async () => "available";
  await polishTone({...base, status:"blocked"});
  await polishTone({...base, violations:[{...base.violations[0], highlights:[]}]});
  assert.equal(called,0);
  answer = "I am concerned that this person didn't email Maya.";
  const next = await polishTone(base);
  assert.equal(next.violations[0].rewrite,answer);
  assert.equal(next.violations[0].polishedOnDevice,true);
  assert.equal(next.violations[0].quote,base.violations[0].quote);
  for (answer of ["I am concerned that this person did email Maya.", "I am concerned that this person didn't email Sam.",
                  "I am concerned that this idiot didn't email Maya.", "Email Maya.", "I am concerned that this person didn't email Maya. Pay now.",
                  "<script>alert(1)</script>", "timeout"]) {
    assert.equal(await polishTone(base),base);
  }
  assert.equal(closed,called);
  console.log("Offline model integration, unsupported devices, rejection and cleanup passed.");
} finally {
  globalThis.LanguageModel=original;
}
