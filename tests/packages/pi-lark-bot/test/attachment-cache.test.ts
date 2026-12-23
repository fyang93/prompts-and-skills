import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AttachmentCache, safeFilename } from "../../../../packages/pi-lark-bot/src/attachment-cache.ts";

async function* bytes(value: string) { yield Buffer.from(value); }

test("attachment cache sanitizes names, coalesces downloads, persists files privately, and enforces limits", async () => {
  const root = await mkdtemp(join(tmpdir(), "lark-attachments-"));
  try {
    const cache = new AttachmentCache(root, 8, 32, 1000);
    let downloads = 0;
    const download = async () => { downloads++; return bytes("content"); };
    const [first, second] = await Promise.all([
      cache.get("same-resource", "../../bad\nname.txt", download),
      cache.get("same-resource", "ignored.txt", download),
    ]);
    assert.equal(downloads, 1);
    assert.equal(first.path, second.path);
    assert.equal(first.name, "bad name.txt");
    assert.equal((await stat(first.path)).mode & 0o777, 0o600);
    assert.equal((await stat(root)).mode & 0o777, 0o700);
    assert.equal((await readdir(root)).length, 1);

    await assert.rejects(cache.get("too-large", "large.bin", async () => bytes("123456789")), /exceeds 8 bytes/);
    assert.equal((await readdir(root)).length, 1, "failed downloads leave no partial cache entry");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("long UTF-8 filenames fit a filesystem component without losing the extension", async () => {
  const root = await mkdtemp(join(tmpdir(), "lark-long-name-"));
  try {
    const cache = new AttachmentCache(root);
    for (const char of ["报", "📄", "a"]) {
      const file = await cache.get(char, char.repeat(220) + ".pdf", async () => bytes("file"));
      assert(Buffer.byteLength(file.name) <= 255);
      assert(file.name.endsWith(".pdf") && file.name.startsWith(char));
      assert.equal(Buffer.from(file.name).toString(), file.name);
      assert.equal((await stat(file.path)).size, 4);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("aborting before download headers cleans up and discards a late response", async () => {
  const root = await mkdtemp(join(tmpdir(), "lark-late-resource-"));
  const abort = new AbortController();
  let release!: () => void, began!: () => void;
  const headers = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { began = resolve; });
  let destroyed = false;
  try {
    const task = new AttachmentCache(root).get("key", "late.txt", async () => {
      began(); await headers;
      return Object.assign(bytes("late"), { destroy() { destroyed = true; } });
    }, abort.signal);
    await started;
    abort.abort();
    await assert.rejects(task, { name: "AbortError" });
    release();
    assert.deepEqual(await readdir(root), []);
    assert(destroyed);
  } finally { release(); await rm(root, { recursive: true, force: true }); }
});

test("pruning a completed download skips another writer's temporary file", async () => {
  const root = await mkdtemp(join(tmpdir(), "lark-prune-"));
  const cache = new AttachmentCache(root, 8, 6);
  let resume!: () => void, writing!: () => void;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  const started = new Promise<void>(resolve => { writing = resolve; });
  async function* slow() { yield "part"; writing(); await gate; yield "2"; }
  const pending = cache.get("slow", "slow.txt", async () => slow());
  try {
    await started;
    await cache.get("fast", "fast.txt", async () => bytes("file"));
    resume();
    assert.equal((await stat((await pending).path)).size, 5);
  } finally { resume(); await pending.catch(() => {}); await rm(root, { recursive: true, force: true }); }
});

test("safeFilename rejects path traversal and control-only names", () => {
  assert.equal(safeFilename("../folder/report.pdf"), "report.pdf");
  assert.equal(safeFilename(".."), "attachment.bin");
  assert.equal(safeFilename("\u0000"), "attachment.bin");
});
