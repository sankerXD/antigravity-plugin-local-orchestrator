import {webSearch} from "./web-search.mjs";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {spawn} from "node:child_process";
import {modes} from "./review.mjs";

export function project(base, folder) {
  if (!base || !path.isAbsolute(base) || typeof folder !== "string" ||
      !folder.trim() || path.isAbsolute(folder) || /[\\\x00-\x1f]/.test(folder) ||
      folder.split("/").some(s => s.startsWith(".") && s !== "."))
    throw Error("请指定工作区下的项目目录");
  const root = fs.realpathSync(base);
  const dir = path.resolve(root, folder);
  if (dir === root || dir === os.homedir() || root === "/" ||
      fs.realpathSync(dir) !== dir || !fs.statSync(dir).isDirectory())
    throw Error("请选择工作区内的独立项目子目录，不能使用链接");
  return dir;
}

const spec = (name, description, fields) => ({type:"function",function:{
  name, description, parameters:{type:"object",additionalProperties:false,
    properties:Object.fromEntries(fields.map(k=>[k,{type:"string"}])),required:fields}
}});
const list = spec("list_files","List a project directory. Use . for project root.",["path"]);
const read = spec("read_file","Read a project text file.",["path"]);
const write = spec("write_file","Create or replace a project text file. Supply complete content.",["path","content"]);
const run = spec("run_command","Run a shell command in project root. Inspect exit code, stdout and stderr.",["command"]);

function sandbox(root, mode, program, args, input, signal) {
  signal?.throwIfAborted();
  if (process.platform !== "darwin") throw Error("自主执行需要 macOS 沙箱");
  const profile = `(version 1)
(deny default)
(import "system.sb")
(allow process-exec process-fork) (allow signal (target self))
(allow sysctl-read)
(allow file-read-metadata)
(allow file-read* file-map-executable (subpath "/System") (subpath "/usr/bin") (subpath "/usr/lib") (subpath "/usr/libexec") (subpath "/usr/share") (subpath "/usr/sbin") (subpath "/usr/local/bin") (subpath "/bin") (subpath "/sbin")
 (subpath "/opt/homebrew/bin") (subpath "/opt/homebrew/Cellar") (subpath "/opt/homebrew/lib") (subpath "/Library/Developer") (subpath "/Library/Apple")
 (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random") (subpath (param "ROOT")))
(allow file-read* (literal "/opt/homebrew/etc/openssl@4/openssl.cnf") (literal "/opt/homebrew/etc/openssl@3/openssl.cnf"))
(allow file-write-data (literal "/dev/null"))
${mode === "read_only" ? "" : '(allow file-write* (subpath (param "ROOT")))'}
(deny file-write* (literal (param "ROOT")))
(deny file-read* file-write* (regex #"/[.][^/]+(/|$)")
 (regex #"/[^/]*(credential|secret|password)[^/]*$") (regex #"[.](pem|p12|pfx|key|kdbx)$"))
(deny network*)`;
  return new Promise((resolve,reject)=>{
    const child=spawn("/usr/bin/sandbox-exec",["-D","ROOT="+root,"-p",profile,program,...args],{
      cwd:root, detached:true, env:{PATH:"/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin",
        LANG:"en_US.UTF-8",HOME:"/var/empty",TMPDIR:root},stdio:["pipe","pipe","pipe"]
    });
    let stdout="",stderr="",expired=false;
    const stop=()=>{if(child.pid)try{process.kill(-child.pid,"SIGKILL");}catch{}};
    const timer=setTimeout(()=>{expired=true;stop();},60000);
    signal?.addEventListener("abort",stop,{once:true});
    child.stdout.setEncoding("utf8").on("data",s=>{if(stdout.length<32768)stdout+=s;});
    child.stderr.setEncoding("utf8").on("data",s=>{if(stderr.length<8192)stderr+=s;});
    child.stdin.on("error",()=>{});
    child.stdin.end(input);
    child.on("error",reject);
    child.on("exit",stop);
    child.on("close",(code,sig)=>{
      clearTimeout(timer);
      signal?.removeEventListener("abort",stop);
      if(signal?.aborted)return reject(signal.reason);
      const clip=(s,n)=>s.length>n?s.slice(0,n)+"…[截断]":s;
      resolve({code,signal:sig,timeout:expired,stdout:clip(stdout,32768),stderr:clip(stderr,8192)});
    });
  });
}

export async function autonomous(root,mode,signal,online=false) {
  if(!modes.includes(mode))throw Error("无效权限");
  const check=await sandbox(root,mode,"/bin/pwd",[],undefined,signal);
  if(check.code!==0)throw Error("本机沙箱启动失败，已停止："+check.signal+check.code+check.stderr.slice(0,350));
  const tools=[list,read];
  if(mode!=="read_only")tools.push(write);
  if(mode==="full_exec")tools.push(run);
  const web=online===true?webSearch():null;
  if(web)tools.push(...web.tools);
  const log=[];
  async function execute(call,abort){
    const name=call.function?.name;
    if(!tools.some(t=>t.function.name===name))throw Error("当前权限不允许该工具");
    const a=JSON.parse(call.function.arguments);
    if(web && (name==="web_search"||name==="read_result"))
      return web.execute(name,a,abort,log);
    let result,label;
    if(name==="run_command"){
      if(typeof a.command!=="string"||!a.command.trim()||a.command.length>4000)throw Error("命令无效");
      label=a.command;
      result=await sandbox(root,mode,"/bin/sh",["-c",a.command],undefined,abort);
    }else{
      if(typeof a.path!=="string"||!a.path||path.isAbsolute(a.path)||a.path.split("/").includes(".."))throw Error("仅允许项目相对路径");
      const file=path.resolve(root,a.path);
      const writing=name==="write_file";
      if(writing && (typeof a.content!=="string"||Buffer.byteLength(a.content)>262144))throw Error("需提供完整内容，最多 256 KiB");
      if(fs.realpathSync(path.dirname(file))!==path.dirname(file) || (fs.existsSync(file) && fs.realpathSync(file)!==file))
        throw Error("不允许通过链接操作文件");
      if(name!=="list_files" && fs.existsSync(file) && (!fs.lstatSync(file).isFile() || fs.lstatSync(file).nlink!==1))throw Error("仅可使用普通文件");
      label=name+" "+a.path;
      result=await sandbox(root,mode,writing?"/usr/bin/tee":name==="list_files"?"/bin/ls":"/bin/cat",
        [file],writing?a.content:undefined,abort);
      if(writing)result.stdout=result.code===0?"已写入 "+Buffer.byteLength(a.content)+" 字节，请读回验证":"";
    }
    log.push({label,code:result.code,timeout:result.timeout});
    return JSON.stringify(result);
  }
  return {tools,execute,log,online:!!web};
}
