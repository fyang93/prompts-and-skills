// Count retrieval attempts only. Never log URLs, queries, headers or payloads.
import { channel } from "node:diagnostics_channel";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
const path = join(process.env.PI_CODING_AGENT_DIR, "requests");
appendFileSync(path, "");
function count(host) {
  if (host && !/^(?:.*\.)?(?:chatgpt\.com|openai\.com)$/.test(host)) appendFileSync(path, "1");
}
channel("undici:request:create").subscribe(({ request }) => count(new URL(request.origin).hostname));
channel("http.client.request.start").subscribe(({ request }) => count(request.host));
