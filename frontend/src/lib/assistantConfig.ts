/** How the bridge is started, as the server says it. */
export interface StartLine {
  command: string
  args: string[]
}

/** What an assistant is given: the usual shape of an MCP client's configuration. */
export const config = ({ command, args }: StartLine) => JSON.stringify({ mcpServers: { aurora: { command, args } } }, null, 2)
