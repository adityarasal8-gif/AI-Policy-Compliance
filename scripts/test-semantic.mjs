// node --experimental-strip-types scripts/test-semantic.mjs
import assert from "node:assert/strict";
import {validateEdit, semanticEdit} from "../packages/shared/src/semantic.ts";

const original = "Maya, please don't send the damn contract to Leo until Friday, even if the vendor calls again.";
const valid = "Maya, please do not send the contract to Leo until Friday, even if the vendor calls again.";
assert.equal(await semanticEdit(original, async()=>valid), valid);
for (const substitute of [valid.replace("Friday","Thursday"), valid.replace("Leo","Lee"),
  valid.replace("not ",""), valid.replace("contract","stupid contract"), "<script>"]) {
  assert.equal(validateEdit(original,substitute),false);
}
for (const [source,result] of [
  ["Hold order AX-72 until Monday.","Hold order BX-72 until Monday."],
  ["We need two days for QA.","We need a day for QA."],
  ["We need two days for QA.","We need two weeks for QA."],
  ["Was the invoice for $1,250 paid twice?","Was the invoice for $1,250 paid?"],
  ["Was the invoice for $1,250 paid twice?","Was the invoice for $1,500 paid twice?"],
  ["you seeing this idiot doing whatever the hell he wants","You see this person acting as they please."],
]) assert.equal(validateEdit(source,result),false);
assert.ok(validateEdit("could u pls double check whether we still need approval before sharing the deck with the client",
  "Could you please double-check whether we still need approval before sharing the deck with the client?"));
assert.ok(validateEdit("unacceptable","Unsatisfactory"));
await assert.rejects(semanticEdit("password is 444",async()=>assert.fail()), /sensitive/);
await assert.rejects(semanticEdit("a".repeat(1201),async()=>assert.fail()), /1200/);
console.log("Meaning and privacy checks passed.");
