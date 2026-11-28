import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { saveAttachment } from "../server/attachments";

test("attachment names cannot escape their private staging directory", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-attachment-"));
  try {
    const item = await saveAttachment(dir, { file_id: "id", file_name: "../../secret.txt" }, new Uint8Array([1, 2]), 10);
    assert.equal(item.type, "uploaded_file");
    if (item.type !== "uploaded_file") return;
    assert.equal(dirname(item.path), dir);
    assert.equal((await stat(item.path)).mode & 0o777, 0o600);
    assert.deepEqual([...await readFile(item.path)], [1, 2]);
    await assert.rejects(saveAttachment(dir, { file_id: "big" }, new Uint8Array(11), 10), /size limit/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
