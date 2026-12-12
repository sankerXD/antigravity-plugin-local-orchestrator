import { validateTuning } from "./tuning.mjs";
import fs from "node:fs";
import path from "node:path";
import { createECDH, createDecipheriv, randomUUID } from "node:crypto";
import { fetchModels, normalizeEndpoints } from "./client.mjs";

// Only the widget gets the public key. Keep plaintext credentials out of tool arguments.
export function channel() {
  const pair = createECDH("prime256v1");
  const publicKey = pair.generateKeys("base64");
  return {
    publicKey,
    open(box) {
      try {
        if (typeof box !== "string" || box.length > 16384) throw Error();
        const bytes = Buffer.from(box, "base64");
        const secret = pair.computeSecret(bytes.subarray(0, 65));
        const d = createDecipheriv("aes-256-gcm", secret, bytes.subarray(65, 77));
        d.setAuthTag(bytes.subarray(-16));
        const value = JSON.parse(Buffer.concat([d.update(bytes.subarray(77, -16)), d.final()]));
        if (!value || typeof value.url !== "string" || typeof value.key !== "string")
          throw Error();
        return value;
      } catch {
        throw Error("无法读取连接设置，请重新打开面板");
      }
    },
  };
}

function endpoint(value) {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" || url.username || url.password || /[?#]/.test(value))
      throw Error();
    return normalizeEndpoints(url.href).apiBase;
  } catch {
    throw Error("请填写 HTTPS 地址，不含账号、参数或片段");
  }
}
export function connections(file, dsh, ssh, fallback = true) {
  const read = (p) => fs.existsSync(p) ? fs.readFileSync(p, "utf8") : "";
  const snapshot = () => read(file) || (fallback && file !== dsh ? read(dsh) : "");
  const raw = () => JSON.parse(snapshot() || "{}");
  const shared = () => JSON.parse(read(dsh) || "{}");
  function info() {
    const cfg = raw();
    if (ssh || cfg.sshHost || path.resolve(file) === path.resolve(dsh)) return;
    let url = "";
    try { url = endpoint(cfg.baseUrl); } catch {}
    let dshUrl = "";
    try {
      const source = shared();
      if (source.apiKey) dshUrl = endpoint(source.baseUrl);
    } catch {}
    return { url, dshUrl, mode: cfg.apiKey ? "own" : cfg.useDshCredentials || fallback && !read(file) && dshUrl ? "shared" : "none" };
  }
  async function save({url, key, mode}, expected) {
    const before = snapshot();
    const current = info();
    if (!current || current.url !== expected) throw Error("配置已变更，请重新打开面板");
    const baseUrl = endpoint(url);
    const same = baseUrl === current.url;
    const next = { ...(read(file) ? raw() : {}), baseUrl, useDshCredentials: mode === "shared" };
    delete next.apiKey;
    let apiKey;
    if (mode === "shared") {
      const source = shared();
      if (baseUrl !== current.dshUrl || !source.apiKey || key)
        throw Error("仅可在 DSH 原地址复用密钥");
      next.baseUrl = source.baseUrl;
      apiKey = source.apiKey;
    } else if (mode === "own") {
      apiKey = key.trim() || (same && current.mode === "own" && raw().apiKey);
      if (!apiKey || !/^[!-~]+$/.test(apiKey)) throw Error("请为此地址填写有效的新密钥");
      next.apiKey = apiKey;
    } else if (mode !== "none" || key) throw Error("请选择密钥来源");
    let data;
    try {
      data = await fetchModels({baseUrl, apiKey});
    } catch (e) {
      throw Error(/^HTTP (401|403)\b/.test(e.message) ? "鉴权失败，请检查密钥" : "连接失败，请检查地址、网络和 HTTPS 证书");
    }
    if (!data.models.length) throw Error("未找到模型，未保存");
    if (!same) { delete next.contextLimits; delete next.modelSettings; }
    if (!data.models.some(m => m.id === next.selectedModel)) next.selectedModel = data.models[0].id;
    if (before !== snapshot()) throw Error("配置已变更，请重新打开面板");
    write(next);
    return data;
  }
  function tune(model, values) {
    if (path.resolve(file) === path.resolve(dsh)) throw Error("请先创建 Codex 独立配置");
    const current = raw();
    const next = read(file) ? current : {
      baseUrl: current.baseUrl, selectedModel: current.selectedModel, useDshCredentials: true,
    };
    if (!read(file) && !next.baseUrl?.startsWith("https://"))
      throw Error("请先保存 HTTPS 连接");
    next.modelSettings = {...next.modelSettings, [model]: validateTuning(values)};
    write(next);
  }
  function write(next) {
    const tmp = file + "." + randomUUID();
    try {
      fs.mkdirSync(path.dirname(file), {recursive:true, mode:0o700});
      fs.writeFileSync(tmp, JSON.stringify(next,null,2)+"\n", {flag:"wx", mode:0o600});
      fs.renameSync(tmp,file);
    } catch {
      throw Error("无法写入 Codex 配置，请检查文件权限");
    } finally {
      try { fs.unlinkSync(tmp); } catch {}
    }
  }
  return {info, save, tune};
}
