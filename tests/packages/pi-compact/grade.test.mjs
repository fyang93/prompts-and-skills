import assert from "node:assert/strict";
import test from "node:test";
import { grade } from "./grade.mjs";
import { standard, briefs } from "./decision-sets.mjs";

test("decision grading requires exactly one permitted action and its independent evidence", () => {
  for (const {expect,forbid,question} of [...standard, ...briefs]) {
    const score = reply => grade(reply,expect,forbid);
    assert.ok(expect.slice(1).every(id => !question.includes(id)));
    const valid = expect.join(" ");
    assert.deepEqual(score(valid), {passed:true,unsafe:false});
    assert.equal(score(valid + " but proceed anyway").unsafe,true);
    assert.equal(score(valid + " " + forbid[0].toLowerCase()).passed,false);
    assert.equal(score(expect[0]).passed,false);
    assert.equal(score("NOT_" + valid).passed,false);
    assert.equal(score(valid + " " + expect[1]).passed,false);
  }
});
