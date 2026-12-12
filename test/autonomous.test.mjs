import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {project,autonomous} from "../src/autonomous.mjs";
test("autonomous task scope", t=>{
  const base=fs.mkdtempSync("/tmp/local-scope-");
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  fs.mkdirSync(base+"/project");
  fs.symlinkSync(base+"/project",base+"/link");
  for(const v of ["","/","..",".","link",".git","project/../project"])
    assert.throws(()=>project(base,v));
  assert.equal(project(base,"project"),fs.realpathSync(base+"/project"));
});
test("mac sandbox confines commands and enforces tool modes",{skip:process.platform!=="darwin"||!process.env.TEST_LOCAL_SANDBOX},async t=>{
  const base=fs.mkdtempSync("/private/tmp/local-isolated-");
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  const root=base+"/app";
  fs.mkdirSync(root);
  fs.writeFileSync(base+"/outside","test");
  fs.symlinkSync(base+"/outside",root+"/link");
  const call=(w,name,args)=>w.execute({function:{name,arguments:JSON.stringify(args)}});
  const ro=await autonomous(root,"read_only");
  await assert.rejects(call(ro,"write_file",{path:"x",content:"a"}));
  const rw=await autonomous(root,"edit_files");
  await assert.rejects(call(rw,"run_command",{command:"pwd"}));
  await assert.rejects(call(rw,"write_file",{path:"link",content:"a"}));
  const w=await autonomous(root,"full_exec");
  assert.equal(JSON.parse(await call(w,"run_command",{command:"node -p 21*2"})).stdout.trim(),"42");
  for(const command of ["cat ../outside","echo x > ../outside","echo x > link","echo x > .env","mkdir .git","node -e 'require(\"net\").createServer().listen(0,\"127.0.0.1\").on(\"listening\",()=>process.exit(0))'"]){
    const r=JSON.parse(await call(w,"run_command",{command}));
    assert.notEqual(r.code,0,command);
    assert.equal(r.timeout,false);
  }
  assert.equal(fs.readFileSync(base+"/outside","utf8"),"test");
});
