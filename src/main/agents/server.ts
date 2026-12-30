import { chmodSync, rmSync } from 'node:fs'
import { createServer, type Socket } from 'node:net'
import { onMessages } from '../../shared/lines.ts'
import type { FromBrowser, ToBrowser, ToolResult } from '../../shared/tools.ts'
import { newAddress } from './address.ts'
import type { Agent, Agents } from './agents.ts'

const isWindows = process.platform === 'win32'

/**
 * Listens for the connectors that agents start. Web pages can never reach it, and neither can
 * other users. The caller must be the only instance.
 */
export function listenForAgents(
  path: string,
  agents: Agents,
  call: (agent: Agent, tool: string, input: unknown) => Promise<ToolResult>,
  onArrive: (agent: Agent) => void,
  onLeave: (agent: Agent) => void,
): void {
  const serve = (socket: Socket): void => {
    let agent: Agent | null = null
    socket.on('error', () => {
      // `close` always follows and does the cleaning.
    })
    socket.on('close', () => {
      if (!agent) return
      agent.disconnect()
      onLeave(agent)
    })
    onMessages(socket, (raw) => {
      const message = raw as ToBrowser
      if (message.type === 'hello') {
        if (agent) return
        agent = agents.connect(message.client, message.folder)
        onArrive(agent)
        return
      }
      if (!agent) return
      if (message.type === 'session') {
        agent.setSession(message.name)
        return
      }
      const { id } = message
      void call(agent, message.tool, message.input).then((result) => {
        const answer: FromBrowser = { id, result }
        if (!socket.destroyed) socket.write(`${JSON.stringify(answer)}\n`)
      })
    })
  }

  const server = createServer(serve)
  server.on('error', (error) => {
    console.error('Agents cannot connect:', error)
  })
  // Nothing left behind for another program to answer on.
  process.once('exit', () => {
    rmSync(path, { force: true })
  })
  server.listen(newAddress(path), () => {
    if (!isWindows) chmodSync(path, 0o600)
  })
}
