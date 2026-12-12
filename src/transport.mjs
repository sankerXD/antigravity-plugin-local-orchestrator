import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { request } from "node:https";
import { Readable } from "node:stream";

// Opt in per host and port. No global trust changes in the DSH host process.
export async function modelFetch(url, options) {
  const u = new URL(url);
  const port = u.port || (u.protocol === "https:" ? "443" : "80");
  if (!/^[a-z0-9.-]+$/i.test(u.hostname)) return fetch(url, options);
  const file = join(homedir(), ".config", "local-orchestrator", "certs", u.hostname + "-" + port + ".pem");
  let ca;
  try {
    ca = readFileSync(file);
  } catch (err) {
    if (err.code === "ENOENT") return fetch(url, options);
    throw err;
  }
  if (u.protocol !== "https:") throw Error("HTTPS required for this model endpoint");
  // Do not forward credentials on redirects. Preserve cancellation and SSE.
  return new Promise((resolve, reject) => {
    const req = request(u, {
      method: options.method, headers: options.headers, signal: options.signal,
      ca, rejectUnauthorized: true, agent: false,
    }, res => {
      try {
        const empty = [204, 205, 304].includes(res.statusCode);
        if (empty) res.resume();
        resolve(new Response(empty ? null : Readable.toWeb(res), {
          status: res.statusCode, statusText: res.statusMessage, headers: res.headers,
        }));
      } catch (err) {
        res.destroy();
        reject(err);
      }
    });
    req.on("error", reject);
    req.end(options.body);
  });
}
