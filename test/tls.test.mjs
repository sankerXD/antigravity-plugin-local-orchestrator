import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import {modelFetch} from '../src/transport.mjs';

test('private certificate for one origin, streaming, no downgrade', async t => {
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'model-tls-'));
  const old=process.env.HOME;
  process.env.HOME=home;
  t.after(()=>{process.env.HOME=old; fs.rmSync(home,{recursive:true,force:true});});
  const dir=path.join(home,'.config/local-orchestrator/certs');
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(home,'req.cnf'),'[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=IP:127.0.0.1\n');
  execFileSync('openssl',['req','-x509','-nodes','-newkey','rsa:2048','-config','req.cnf','-keyout','key','-out','cert','-days','1'],{cwd:home,stdio:'ignore'});
  const cert=fs.readFileSync(path.join(home,'cert'));
  const api=https.createServer({cert,key:fs.readFileSync(path.join(home,'key'))},(req,res)=>{
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.write('data: test\n\n');
    res.end('data: [DONE]\n\n');
  });
  t.after(()=>api.close());
  await new Promise(resolve=>api.listen(0,'127.0.0.1',resolve));
  const port=api.address().port;
  const url='https://127.0.0.1:'+port+'/v1';
  const file=path.join(dir,'127.0.0.1-'+port+'.pem');
  fs.writeFileSync(file,'invalid');
  await assert.rejects(modelFetch(url,{}));
  fs.writeFileSync(file,cert);
  await assert.rejects(modelFetch(url.replace('https:','http:'),{}),/HTTPS required/);
  assert.equal(await (await modelFetch(url,{})).text(),'data: test\n\ndata: [DONE]\n\n');
});
