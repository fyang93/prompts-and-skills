import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";

const python = process.env.FREEHAND_PYTHON ?? "python3";
const bridge = String.raw`
import json
from importlib.metadata import version
from pathlib import Path
from types import SimpleNamespace
from freehand.runtime import agent, compaction, providers

if version("freehand-ai") != "0.1.5":
    raise RuntimeError("Expected freehand-ai 0.1.5")

provider = providers.Responses()

def message(role, text):
    kind = "input_text" if role == "user" else "output_text"
    return {"type": "message", "role": role, "content": [{"type": kind, "text": text}]}

# The replay supplies results, not call names or arguments. Don't invent calls.
items = [provider.tool_result(str(i), text) if role == "tool" else message(role, text)
         for i, (role, text) in enumerate(json.loads(input()))]

def call_model():
    request = replay._summary_request
    # The callback has one string channel, not separate system/user roles.
    prompt = request.prompt + "\n\n" + compaction.text(request.items[0]["content"])
    print(json.dumps({"prompt": prompt}), flush=True)
    return {"status": "completed", "output": [message("assistant", json.loads(input()))]}

def noop(*args, **kwargs):
    pass

def event(kind, **fields):
    if kind == "compaction_failed":
        raise RuntimeError(fields["error"])

# Run the installed fallback, including prepare, serialize, split prompts,
# summary wrapping and the native estimate check. No live Agent or archive.
agent.write_json = noop
replay = SimpleNamespace(
    cfg={"compaction": {"keep_recent_tokens": 4096}}, items=items, provider=provider,
    prompt="", tools=[], meta={"turn": 0, "last_context_tokens": 0}, context_est=None,
    call_model=call_model, account=noop, _check_cancel=noop, compaction_event=event,
    observe=noop, trace=SimpleNamespace(edit=noop), out_dir=Path("."), transcript_sha=None,
    load_transcript_if_edited=noop, save_transcript=noop, save_meta=noop,
)
if not agent.Agent.compact_context(replay, force=True):
    raise RuntimeError("Freehand found no valid fixed cut")

# serialize() clips tool results at 2000 characters for summarization only.
def render(item):
    if item["type"] == "function_call_output":
        return "[Tool result]: " + item["output"]
    return compaction.serialize([item], provider)

print(json.dumps({"history": "\n\n".join(map(render, replay.items)), "cuts": 1}))
`;

export async function freehand({ events, complete }) {
  const child = spawn(python, ["-IB", "-c", bridge], { env: {} });
  await once(child, "spawn");
  const closed = once(child, "close");
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    stderr += chunk;
  });
  // An early Python failure can close stdin mid-write; report it on close.
  child.stdin.on("error", (error) => {
    stderr += error.message + "\n";
  });
  const lines = createInterface({ input: child.stdout });
  try {
    child.stdin.write(JSON.stringify(events) + "\n");
    let result;
    for await (const packet of lines) {
      const data = JSON.parse(packet);
      if ("prompt" in data) {
        const reply = await complete(data.prompt);
        if (typeof reply !== "string") throw new TypeError("Expected a summary string");
        child.stdin.write(JSON.stringify(reply) + "\n");
      } else {
        result = data;
      }
    }
    const [code] = await closed;
    if (code !== 0 || !result) throw new Error(stderr.trim() || "Freehand exited without a result");
    return result;
  } finally {
    child.stdin.end();
    if (child.exitCode === null) child.kill();
  }
}
