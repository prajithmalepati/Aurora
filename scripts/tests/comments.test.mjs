import assert from "node:assert/strict"
import test from "node:test"

import { comments, problems } from "../comments.mjs"

test("labels, numbers and the old backend are found in every kind of comment", () => {
  for (const line of [
    "  // --- WD-11 race fix: neutralize old engine ---",
    "// Staleness guard (§0.5): rapid skip",
    " /* Phase 4 brings the rest */",
    "/// Same as before PR 86",
    "let a = 1; // see #142",
    "/// Uses real SHA-1 (matching Python hashlib.sha1)",
  ]) assert.equal(problems("a.rs", line).length, 1, line)
})

test("a block is read to its end, and code after it is not", () => {
  assert.deepEqual(comments("/* one\n   two */\ncode()").map(([line]) => line), [1, 2])
  assert.equal(problems("a.ts", "/* one\n   WD-11 */\nconst phase = 'WD-12'").length, 1)
})

test("code, colours, addresses and encodings are left alone", () => {
  for (const line of ['const url = "http://a.b/#12"', "// white is #fff, black #000000", "/// UTF-8, or else Windows-1252", 'const python = "Python"', "// SHA-1 of the file", "//! Reading a `207 Multi-Status` answer (RFC 4918 §9.1, §13)."]) {
    assert.deepEqual(problems("a.ts", line), [], line)
  }
})

test("the files that read an old library may name its backend", () => {
  assert.deepEqual(problems("rust/core/src/paths.rs", "//! The same folders as those of the Python backend"), [])
})
