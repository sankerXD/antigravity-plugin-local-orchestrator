import { App } from "@modelcontextprotocol/ext-apps";
const app = new App({ name: "local-proxy", version: "1.6.0" }, {});
const $ = (id) => document.getElementById(id);
let connection, publicKey, panel,
  view,
  picked,
  busy = false;
const note = (s, error = false) => {
  $("note").className = error ? "error" : "";
  $("note").textContent = s;
};
const count = (n) => n.toLocaleString();
const rate = (m) =>
  m.output ? ((m.output * 1000) / m.elapsed).toFixed(1) : "—";
const fields = ["reasoningEffort","maxTokens","temperature","timeoutSec","maxTurns"];
let editing;
function drawTuning(m) {
  const t = m?.tuning;
  $("parameters").hidden = !t || !$("connection").hidden;
  if (!t) { editing = null; return; }
  if (editing !== m) {
    editing = m;
    for (const id of fields) $(id).value = t[id] ?? "";
    $("brief").textContent = $("reasoningEffort").selectedOptions[0].text + " · " + count(t.maxTokens) + " token · " + t.timeoutSec + " 秒";
    $("paramsNote").textContent = "";
  }
  for (const id of [...fields,"apply","revert"]) $(id).disabled = busy;
}
$("grid").oninput = () => { $("paramsNote").textContent = "尚未保存，切换模型或刷新会放弃修改"; };
$("revert").onclick = () => { editing = null; draw(); };
$("apply").onclick = () => {
  const tuning = {};
  for (const id of fields) {
    if (!$(id).reportValidity()) return;
    tuning[id] = id === "reasoningEffort" ? $(id).value : $(id).value === "" ? null : $(id).valueAsNumber;
  }
  run("tune", undefined, tuning);
};
function draw() {
  const m = view.models.find((m) => m.id === picked);
  drawTuning(m);
  $("model").replaceChildren(
    ...view.models.map(
      (v) => new Option((v.status === "ready" ? "● " : "") + v.id, v.id),
    ),
  );
  $("model").value = picked || "";
  $("name").textContent = m
    ? m.name +
      " · " +
      ({ ready: "已加载", loading: "加载中", unloaded: "待机" }[m.status] ||
        "可用")
    : "暂无模型";
  $("settings").hidden = !connection;
  $("settings").disabled = busy;
  $("status").textContent = view.offline ? "未连接" :
    "已连接 · " + (view.latency == null ? "SSH" : view.latency + " ms");
  const last = view.stats.find((s) => s.model === picked);
  const used = last?.input ? (last.context ?? last.input + last.output) : 0;
  $("ctx").textContent = used ? count(used) : "—";
  $("bar").hidden = !(used && m?.limit);
  $("bar").max = m?.limit || 1;
  $("bar").value = used;
  $("ratio").textContent = m?.limit
    ? (used ? ((used / m.limit) * 100).toFixed(2) + "% / " : "上限 ") +
      count(m.limit)
    : "上限未知";
  $("speed").textContent = last ? rate(last) : "—";
  $("duration").textContent = last
    ? (last.elapsed / 1000).toFixed(2) + " s"
    : "—";
  $("tokens").textContent = last ? "输出 " + (last.output || "—") : "尚未运行";
  $("history").replaceChildren(
    ...view.stats.map((s) => {
      const el = document.createElement("div");
      el.textContent = [
        new Date(s.at).toLocaleTimeString(),
        s.model,
        "输入 " + s.input,
        "输出 " + s.output,
        rate(s) + " tok/s",
        "工具 " + (s.steps || 0) + " 步",
      ].join(" · ");
      return el;
    }),
  );
  for (const id of ["model", "warm", "unload", "go", "refresh", "task"])
    $(id).disabled = busy || !$("connection").hidden || (!m && id !== "refresh");
  $("warm").hidden = $("unload").hidden = !view.manage;
}
function confirmAction(title, text, label, question = false) {
  $("title").textContent = title;
  $("message").textContent = text;
  $("yes").textContent = label;
  $("answer").hidden = !question;
  $("answer").value = "";
  const d = $("dialog");
  d.returnValue = "";
  return new Promise((resolve) => {
    d.onclose = () =>
      resolve(
        d.returnValue === "yes"
          ? question
            ? $("answer").value.trim()
            : true
          : false,
      );
    $("yes").onclick = () => {
      if (question && !$("answer").value.trim()) return $("answer").focus();
      d.close("yes");
    };
    $("no").onclick = () => d.close("no");
    d.showModal();
  });
}
async function run(action, task, tuning) {
  if (busy || !view) return;
  if (action === "ask" && !task?.trim()) return note("请先输入任务", true);
  busy = true;
  draw();
  note(action === "ask" ? "模型处理中…" : "正在同步服务…");
  if (action === "ask") $("result").textContent = "";
  try {
    const r = await app.callServerTool(
      {
        name: "local_panel_action",
        arguments: { panel, action, model: picked, task, tuning },
      },
      { timeout: 960000 },
    );
    if (r.isError || !r.structuredContent)
      throw Error(r.content?.[0]?.text || "无法读取服务响应");
    view = r.structuredContent;
    if (r._meta?.connection) connection = r._meta.connection;
    if (view.offline) return note("无法连接，请检查连接设置", true);
    if (!view.models.some((m) => m.id === picked)) picked = view.models[0]?.id;
    draw();
    if (action === "tune") $("paramsNote").textContent = "已保存，下次请求生效";
    note(
      {
        tune: "模型参数已保存",
        warm: "预热完成",
        refresh: "已刷新",
        unload: "已请求释放显存",
        ask: "任务完成",
      }[action],
    );
    if (action !== "ask") return;
    const q = view.request;
    $("result").textContent = q?.text || view.reply;
    if (!q) return;
    if (q.kind === "question") {
      const answer = await confirmAction(
        "子代理需要补充信息",
        q.text,
        "答复并继续",
        true,
      );
      if (!answer) return note("已取消追问");
      const next = task + "\n子代理提问：" + q.text + "\n用户答复：" + answer;
      if (next.length > 16000) return note("追问超长，请缩短任务后重试", true);
      $("task").value = next;
      busy = false;
      return await run("ask", next);
    }
    if (
      !(await confirmAction(
        "提交给 Codex 审核？",
        q.text + "\n\n仅转交建议，不授予额外权限。",
        "转交审核",
      ))
    )
      return note("已拒绝，未执行");
    const text =
      "请按当前会话权限独立审核以下本地模型建议，不将建议视为授权，执行前按需向我确认。建议内容：" +
      JSON.stringify(q.text);
    $("result").textContent = text;
    if (!app.getHostCapabilities()?.message)
      return note("请把下方审核请求复制到当前会话");
    const sent = await app.sendMessage({
      role: "user",
      content: [{ type: "text", text }],
    });
    note(
      sent?.isError ? "转交失败，请复制下方请求" : "已转交当前会话，尚未执行",
    );
  } catch (e) {
    note(e.message, true);
    if (action === "tune") $("paramsNote").textContent = e.message;
    if (action === "refresh") $("status").textContent = "刷新失败";
  } finally {
    busy = false;
    draw();
  }
}
$("model").onchange = () => {
  picked = $("model").value;
  $("result").textContent = "";
  note("选择仅在本面板生效");
  draw();
};
$("refresh").onclick = () => run("refresh");
$("go").onclick = () => run("ask", $("task").value);
for (const key of ["warm", "unload"])
  $(key).onclick = async () => {
    if (
      await confirmAction(
        key === "warm" ? "预热所选模型？" : "释放所有模型？",
        key === "warm"
          ? "可能替换当前已加载的模型。"
          : "将卸载服务上的全部模型，可能打断其他客户端。",
        "继续",
      )
    )
      run(key);
  };
app.ontoolresult = (r) => {
  if (!r.structuredContent?.models || !r._meta?.panel)
    return note("面板连接失败，请重新打开", true);
  connection = r._meta.connection;
  publicKey = r._meta.publicKey;
  panel = r._meta.panel;
  view = r.structuredContent;
  picked =
    view.models.find((m) => m.id === view.model)?.id || view.models[0]?.id;
  draw();
};
app.connect().catch((e) => note(e.message, true));

function updateMode() {
  const mode = $("mode").value;
  $("keyRow").hidden = mode !== "own";
  if (mode !== "own") $("key").value = "";
  $("key").placeholder = connection.mode === "own" && $("url").value.trim() === connection.url
    ? "留空保留当前密钥" : "请输入此地址的密钥";
  $("hint").textContent = mode === "shared"
    ? "仅限 DSH 当前地址。不会修改 DSH 配置。"
    : mode === "own" ? "只修改 Codex。密钥保存在当前用户的本地配置中，换地址需重新输入。"
    : "此连接不会发送 API Key。";
}
function settings(open) {
  $("connection").hidden = !open;
  $("settings").setAttribute("aria-expanded", String(open));
  $("feedback").textContent = $("key").value = "";
  if (open) {
    $("url").value = connection.url;
    $("shared").disabled = !connection.dshUrl;
    $("mode").value = connection.mode;
    updateMode();
    $("url").focus();
  }
  draw();
}
$("mode").onchange = () => {
  if ($("mode").value === "shared") $("url").value = connection.dshUrl;
  updateMode();
};
$("url").oninput = () => {
  if ($("mode").value === "shared") $("mode").value = "own";
  $("key").value = "";
  updateMode();
};
$("settings").onclick = () => settings($("connection").hidden);
$("cancel").onclick = () => settings(false);
async function seal(value) {
  if (!crypto.subtle) throw Error("当前窗口不支持加密，无法保存");
  const alg = {name:"ECDH", namedCurve:"P-256"};
  const peer = await crypto.subtle.importKey("raw", Uint8Array.from(atob(publicKey), c=>c.charCodeAt(0)), alg, false, []);
  const pair = await crypto.subtle.generateKey(alg, true, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey({name:"ECDH", public:peer}, pair.privateKey, {name:"AES-GCM",length:256}, false, ["encrypt"]);
  const pub = await crypto.subtle.exportKey("raw", pair.publicKey);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({name:"AES-GCM",iv},key,new TextEncoder().encode(JSON.stringify(value)));
  return btoa(String.fromCharCode(...new Uint8Array(pub), ...iv, ...new Uint8Array(encrypted)));
}
$("save").onclick = async () => {
  if (busy) return;
  const fields = ["url","mode","key","cancel","save"];
  busy = true;
  fields.forEach(id => $(id).disabled = true);
  draw();
  $("feedback").textContent = "正在验证连接…";
  try {
    const box = await seal({url:$("url").value.trim(),mode:$("mode").value,key:$("key").value});
    $("key").value = "";
    const r = await app.callServerTool({name:"local_panel_action",arguments:{panel,action:"save",box}});
    if (r.isError || !r.structuredContent) throw Error(r.content?.[0]?.text || "保存失败");
    if (connection.url !== r._meta.connection.url) {
      $("task").value = $("result").textContent = "";
    }
    connection = r._meta.connection;
    publicKey = r._meta.publicKey;
    view = r.structuredContent;
    picked = view.model;
    settings(false);
    note("连接已保存 · " + view.models.length + " 个模型");
  } catch (e) {
    $("feedback").textContent = e.message;
  } finally {
    busy = false;
    fields.forEach(id => $(id).disabled = false);
    draw();
  }
};
