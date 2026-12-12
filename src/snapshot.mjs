// No filesystem access. Operate exclusively on the submitted snapshot.
export const searchTool = {
  type: "function",
  function: {
    name: "search_snapshot",
    description: "Count non-overlapping literal matches and return up to 30 matching line numbers in the submitted task and files. Use only when useful.",
    parameters: {
      type: "object", additionalProperties: false, required: ["query"],
      properties: {query: {type:"string",minLength:1,maxLength:256}},
    },
  },
};
export function search(call, task, files) {
  if (call.function?.name !== "search_snapshot") throw Error("未授权的工具");
  let query;
  try { query = JSON.parse(call.function.arguments).query; } catch {}
  if (typeof query !== "string" || !query || query.length > 256 || /[\r\n]/.test(query))
    return "请提供 1–256 个字符的单行检索词";
  let count = 0;
  const lines = [];
  for (const [name, text] of [["<task>", task], ...Object.entries(files)]) {
    let line = 0;
    for (const row of text.split("\n")) {
      line++;
      if (!row.includes(query)) continue;
      if (lines.length < 30) lines.push([name, line]);
      count += row.split(query).length - 1;
    }
  }
  return JSON.stringify({ count, lines });
}
