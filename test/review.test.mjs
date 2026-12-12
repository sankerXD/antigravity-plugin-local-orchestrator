import test from "node:test";
import assert from "node:assert/strict";
import {instructions, proposal, modes} from "../src/review.mjs";
const edit = {kind:"edit", path:"src/a.js", change:"export default 42;", risk:"变更返回值"};
const exec = {kind:"exec", cwd:".", command:"npm test", risk:"运行测试"};
const check = (obj, mode) => proposal(JSON.stringify(obj), mode)?.kind;
test("panel permissions gate typed proposals without blocking questions", () => {
  assert.throws(()=>instructions("admin"));
  assert.deepEqual(modes.map(m=>check(edit,m)),["blocked","edit","edit"]);
  assert.deepEqual(modes.map(m=>check(exec,m)),["blocked","blocked","exec"]);
  for (const m of modes) {
    assert.equal(check({question:"语言？"},m),"question");
    assert.equal(check({approval:"arbitrary"},m),"blocked");
    assert.equal(check({...edit,path:"../file"},m),"blocked");
    assert.equal(check({...exec,cwd:"/tmp"},m),"blocked");
    assert.equal(check({...exec,risk:""},m),"blocked");
  }
});
