export const defaults = {
  reasoningEffort: "low", maxTokens: 4096, temperature: null, timeoutSec: 300, maxTurns: 20,
};
export const tuningSchema = {
  type: "object", additionalProperties: false, required: Object.keys(defaults),
  properties: {
    reasoningEffort: {type:"string", enum:["","none","low","medium","high","xhigh"]},
    maxTokens: {type:"integer", minimum:256, maximum:131072},
    temperature: {type:["number","null"], minimum:0, maximum:2},
    timeoutSec: {type:"integer", minimum:15, maximum:900},
    maxTurns: {type:"integer", minimum:1, maximum:40},
  },
};
export function validateTuning(input) {
  const out = {};
  for (const [key, rule] of Object.entries(tuningSchema.properties)) {
    const v = input?.[key];
    const valid = rule.enum ? rule.enum.includes(v)
      : (key === "temperature" && v === null) ||
        (Number.isFinite(v) && (rule.type !== "integer" || Number.isInteger(v))
          && v >= rule.minimum && v <= rule.maximum);
    if (!valid) throw Error("模型参数无效，请检查 " + key);
    out[key] = v;
  }
  return out;
}
export function tuningFor(cfg, model) {
  if (!Object.hasOwn(cfg.modelSettings || {}, model)) return defaults;
  return validateTuning(cfg.modelSettings[model]);
}
