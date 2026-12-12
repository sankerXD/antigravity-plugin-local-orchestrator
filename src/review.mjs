// These are proposal limits. The MCP process never applies patches or runs commands.
export const modes = ["read_only", "edit_files", "full_exec"];

export function instructions(mode) {
  if (!modes.includes(mode)) throw Error("无效的面板权限");
  const base = '你不能直接写入或执行，不能声称已操作。信息不足时仅返回 JSON {"question":"需要补充的信息"}。其他普通问题直接回答。';
  if (mode === "read_only") return base + "当前只读，仅分析。需要操作时说明应切换的权限，不要请求审批。";
  const edit = '需要新建或修改文件时只返回 JSON {"kind":"edit","path":"项目相对文件路径","change":"完整的新文件内容或具体补丁","risk":"目的及影响"}。每次只提议一项，交由 Codex 审核。';
  return base + edit + (mode === "full_exec"
    ? '需要执行时只返回 JSON {"kind":"exec","cwd":".","command":"完整命令","risk":"目的及影响"}，cwd 为项目相对目录。'
    : "当前只允许文件修改提案，不允许命令。");
}

export function allowed(mode, kind) {
  return modes.includes(mode) && (kind === "question" ||
    (kind === "edit" && mode !== "read_only") ||
    (kind === "exec" && mode === "full_exec"));
}

function relative(value) {
  return typeof value === "string" && value.trim() && value.length <= 512 &&
    !/^(?:[~/]|[A-Za-z]:)|[\\\x00-\x1f]|(?:^|\/)\.\.(?:\/|$)/.test(value);
}
export function proposal(text, mode) {
  let obj;
  try { obj = JSON.parse(text.replace(/^```(?:json)?\s*/i, "").replace(/```$/, "")); }
  catch { return; }
  if (!obj || typeof obj !== "object") return;
  if (typeof obj.question === "string" && obj.question.trim() && obj.question.length <= 1800)
    return {kind:"question", text:obj.question};
  const kind = obj.kind;
  if (!["edit","exec"].includes(kind) && !obj.approval) return;
  if (!allowed(mode, kind) || kind === "question")
    return {kind:"blocked", text:"当前权限或提案格式不允许转交此操作。"};
  const edit = kind === "edit";
  const target = edit ? obj.path : obj.cwd;
  const value = edit ? obj.change : obj.command;
  const valid = v => typeof v === "string" && v.trim() && !/[\x00\u202a-\u202e\u2066-\u2069]/.test(v);
  if (!relative(target) || !valid(target) || !valid(value) || !valid(obj.risk) ||
      obj.risk.length > 1200 || value.length > (edit ? 24000 : 4000))
    return {kind:"blocked", text:"提案缺少有效的项目相对路径、操作内容或风险说明，或内容过长。"};
  return {kind, text:(edit ? "文件：" : "工作目录：") + target +
    "\n目的与影响：" + obj.risk + (edit ? "\n修改内容：\n" : "\n命令：\n") + value};
}
