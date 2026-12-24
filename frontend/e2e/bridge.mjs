// What an assistant does: starts `aurora_server mcp` and talks to it over stdin and stdout.
import { spawn } from "node:child_process"
import { createInterface } from "node:readline"

export function startBridge(server, db) {
  const child = spawn(server, ["mcp"], { env: { ...process.env, AURORA_DB_PATH: db }, stdio: ["pipe", "pipe", "inherit"] })
  const waiting = []
  createInterface({ input: child.stdout }).on("line", (line) => waiting.shift()?.(JSON.parse(line)))
  let id = 0
  const ask = (method, params) => new Promise((done) => {
    waiting.push(done)
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) + "\n")
  })
  return {
    ask,
    /** A tool's answer: its data, or what it said was wrong. */
    async call(name, args = {}) {
      const { result } = await ask("tools/call", { name, arguments: args })
      const { text } = result.content[0]
      return result.isError ? { error: text } : JSON.parse(text)
    },
    stop: () => child.stdin.end(),
  }
}
