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
): () => void {
  const sockets = new Map<Socket, Agent | null>()
  let disposed = false
  const serve = (socket: Socket): void => {
    if (disposed) {
      socket.destroy()
      return
    }
    sockets.set(socket, null)
    let agent: Agent | null = null
    socket.on('error', () => {
      // `close` always follows and does the cleaning.
    })
    socket.on('close', () => {
      sockets.delete(socket)
      if (!agent || disposed) return
      agent.disconnect()
      onLeave(agent)
    })
    onMessages(socket, (raw) => {
      if (disposed) return
      const message = raw as ToBrowser
      if (message.type === 'hello') {
        if (agent) return
        agent = agents.connect(message.client, message.folder)
        sockets.set(socket, agent)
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
        if (!disposed && !socket.destroyed) socket.write(`${JSON.stringify(answer)}\n`)
      })
    })
  }

  const server = createServer(serve)
  server.on('error', (error) => {
    console.error('Agents cannot connect:', error)
  })
  const cleanup = (): void => {
    rmSync(path, { force: true })
  }
  // Nothing left behind for another program to answer on.
  process.once('exit', cleanup)
  server.listen(newAddress(path), () => {
    if (!isWindows && !disposed) chmodSync(path, 0o600)
  })

  return () => {
    if (disposed) return
    disposed = true
    process.off('exit', cleanup)
    const active = [...sockets.entries()]
    sockets.clear()
    for (const [socket, agent] of active) {
      socket.destroy()
      if (agent?.connected) agent.disconnect()
    }
    server.close()
    cleanup()
  }
}
