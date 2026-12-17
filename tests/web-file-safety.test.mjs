import assert from "node:assert/strict";
import test from "node:test";
import { fileRevision } from "../web/client/shared/fileSafety.js";
import { writeHandle } from "../web/client/shared/files.js";

const makeHandle = () => {
  const state = { file: { size: 3, lastModified: 10 }, writes: 0, closed: false, aborted: false, fail: false };
  const handle = {
    getFile: async () => ({ ...state.file }),
    createWritable: async () => ({
      write: async (bytes) => {
        state.writes += 1;
        if (state.fail) throw new Error("disk full");
        state.file = { size: bytes.byteLength ?? bytes.length, lastModified: state.file.lastModified + 1 };
      },
      close: async () => { state.closed = true; },
      abort: async () => { state.aborted = true; },
    }),
  };
  return { state, handle };
};
test("external edits are rejected before opening a write stream", async () => {
  const { state, handle } = makeHandle();
  const expected = fileRevision(await handle.getFile());
  state.file.lastModified += 1;
  await assert.rejects(writeHandle(handle, new Uint8Array([1]), expected), { name: "FileChangedError" });
  assert.equal(state.writes, 0);
});
test("a changed size blocks overwrite even with the same timestamp", async () => {
  const { state, handle } = makeHandle();
  const expected = fileRevision(state.file);
  state.file.size += 1;
  await assert.rejects(writeHandle(handle, new Uint8Array([1]), expected), { name: "FileChangedError" });
  assert.equal(state.writes, 0);
});
test("successful writes return the revision for the next save", async () => {
  const { state, handle } = makeHandle();
  let expected = fileRevision(state.file);
  expected = await writeHandle(handle, new Uint8Array([1, 2]), expected);
  assert.deepEqual(expected, state.file);
  await writeHandle(handle, new Uint8Array([3]), expected);
  assert.equal(state.writes, 2);
  assert.equal(state.closed, true);
});
test("a write failure aborts the stream", async () => {
  const { state, handle } = makeHandle();
  state.fail = true;
  await assert.rejects(writeHandle(handle, new Uint8Array([1]), fileRevision(state.file)), /disk full/);
  assert.equal(state.aborted, true);
  assert.equal(state.closed, false);
});
test("an explicitly chosen destination does not need an opening revision", async () => {
  const { state, handle } = makeHandle();
  await writeHandle(handle, new Uint8Array([1]));
  assert.equal(state.writes, 1);
});
test("deleted originals remain unsaved", async () => {
  const { state, handle } = makeHandle();
  const expected = fileRevision(state.file);
  handle.getFile = async () => { throw Object.assign(new Error("gone"), { name: "NotFoundError" }); };
  await assert.rejects(writeHandle(handle, new Uint8Array([1]), expected), /다른 이름/);
  assert.equal(state.writes, 0);
});
