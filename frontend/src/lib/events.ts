/** The `data:` events of a server's stream, one after the other until it ends. A line that is not ours is passed over. */
export async function* eventsOf(res: Response, signal?: AbortSignal): AsyncGenerator<unknown> {
  const reader = res.body!.getReader()
  signal?.addEventListener("abort", () => void reader.cancel().catch(() => {}))
  const decoder = new TextDecoder()
  let rest = ""
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return
    const lines = (rest + decoder.decode(value, { stream: true })).split("\n")
    rest = lines.pop() ?? ""
    for (const line of lines) {
      if (!line.startsWith("data: ")) continue
      let event: unknown
      try {
        event = JSON.parse(line.slice(6))
      } catch {
        continue
      }
      yield event
    }
  }
}
