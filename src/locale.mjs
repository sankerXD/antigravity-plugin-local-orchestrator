import labels from "./labels.json";

// Capture only the template's original labels. Never translate user input,
// model replies or tool output inserted later.
const entries = [];
function capture(node, field) {
  const source = node[field];
  if (!source || !Object.hasOwn(labels, source.trim())) return;
  const english = source.replace(source.trim(), labels[source.trim()]);
  entries.push({node,field,source,english});
}
const walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT);
while (walker.nextNode()) {
  const node = walker.currentNode;
  if (!node.parentElement.closest("script,style,textarea")) capture(node,"data");
}
for (const el of document.querySelectorAll("[title],[placeholder],[aria-label]"))
  for (const attr of ["title","placeholder","aria-label"])
    if (el.hasAttribute(attr)) capture(el.getAttributeNode(attr),"value");

let chinese;
export const tr = (zh,en) => chinese ? zh : en;
export function setLocale(locale) {
  const next = /^zh/i.test(locale || navigator.language || "zh");
  if (next === chinese) return false;
  chinese = next;
  document.documentElement.lang = chinese ? "zh-CN" : "en";
  for (const {node,field,source,english} of entries)
    if (node[field] === source || node[field] === english) node[field] = tr(source,english);
  return true;
}
setLocale();

// Match plugin diagnostics only, never rewrite the contents of a model answer.
const diagnostics = new Map([
  ["面板已过期，请重新打开。","Panel expired. Reopen it."],
  ["服务地址已更改，请重新打开面板","Service changed. Reopen the panel."],
  ["无法连接服务，请检查连接设置","Cannot connect. Check connection settings."],
  ["请重新选择模型","Select a model again."],
  ["地址已变化，请重新打开面板","Endpoint changed. Reopen the panel."],
  ["此服务不支持该操作","This service does not support this action."],
  ["任务长度上限为 16000 字符","Tasks can contain up to 16,000 characters."],
  ["无法读取连接设置，请重新打开面板","Cannot read settings. Reopen the panel."],
  ["请填写 HTTPS 地址，不含账号、参数或片段","Use an HTTPS URL without credentials, query or fragment."],
  ["配置已变更，请重新打开面板","Settings changed. Reopen the panel."],
  ["仅可在 DSH 原地址复用密钥","DSH keys can only be used with the original endpoint."],
  ["请为此地址填写有效的新密钥","Enter a valid new key for this endpoint."],
  ["请选择密钥来源","Choose a key source."],
  ["鉴权失败，请检查密钥","Authentication failed. Check the API key."],
  ["连接失败，请检查地址、网络和 HTTPS 证书","Check the URL, network and HTTPS certificate."],
  ["未找到模型，未保存","No models found. Settings were not saved."],
  ["请先创建 Codex 独立配置","Create a separate Codex configuration first."],
  ["请先保存 HTTPS 连接","Save an HTTPS connection first."],
  ["无法写入 Codex 配置，请检查文件权限","Cannot save Codex settings. Check file permissions."],
  ["当前权限或提案格式不允许转交此操作。","This permission level or proposal format does not allow forwarding."],
  ["提案缺少有效的项目相对路径、操作内容或风险说明，或内容过长。","Proposal too long or missing a valid relative path, action or risk description."],
  ["请指定工作区下的项目目录","Specify a project folder within the workspace."],
  ["请选择工作区内的独立项目子目录，不能使用链接","Choose a project subfolder within the workspace. Links are not allowed."],
  ["达到单轮或任务总时限","Turn or task timed out."],
]);
export function diagnostic(text) {
  return chinese ? text : diagnostics.get(text) || text;
}
