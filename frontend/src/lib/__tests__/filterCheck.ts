/// <reference types="node" />
import { existsSync } from "fs"
import { resolve, dirname } from "path"
import { fileURLToPath } from "url"

const RUST_WORKSPACE = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../rust")

/** Where cargo puts the parser the query tests ask; throws if it is not built. */
export function filterCheckBin(): string {
  // a relative CARGO_TARGET_DIR is meant from where cargo runs, the Rust workspace
  const bin = resolve(
    RUST_WORKSPACE, process.env.CARGO_TARGET_DIR || "target", "debug",
    process.platform === "win32" ? "filter_check.exe" : "filter_check",
  )
  if (!existsSync(bin)) {
    throw new Error(`No parser at ${bin}. Build it with: cargo build -p aurora_core --bin filter_check (in ${RUST_WORKSPACE})`)
  }
  return bin
}
