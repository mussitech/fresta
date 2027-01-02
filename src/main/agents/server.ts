import { chmodSync, rmSync, statSync } from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import { dirname } from 'node:path'
import { onMessages } from '../../shared/lines.ts'
import { TO_BROWSER, type FromBrowser, type ToolResult } from '../../shared/tools.ts'
import { newAddress } from './address.ts'
import type { Agent } from './agents.ts'

const isWindows = process.platform === 'win32'

/**
 * A socket is for its owner alone from the moment it is there: the file is made as the call is, with
 * the umask of then. Its folder takes no one else's writing either. Where that cannot be had, no
 * agent connects.
 */
function listenAsOwners(server: Server, address: string, path: string): void {
  if (isWindows) {
    server.listen(address)
    return
  }
  try {
    const folder = dirname(path)
    const { mode } = statSync(folder)
    if (mode & 0o022) chmodSync(folder, mode & 0o7755)
    const before = process.umask(0o077)
    try {
      server.listen(address)
    } finally {
      process.umask(before)
    }
    chmodSync(path, 0o600)
  } catch (error: unknown) {
    console.error('Agents cannot connect:', error)
    server.close()
  }
}

/**
 * Listens for the connectors that agents start. Web pages can never reach it, and neither can
 * other users. The caller must be the only instance.
 */
export function listenForAgents(
  path: string,
  /** Where a new connection goes; null when no profile takes it, and it is then closed. */
  agents: { connect: (client: string, folder: string) => Agent | null },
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
      // Any program of this user can write here. What does not parse ends this socket alone.
      const message = TO_BROWSER.parse(raw)
      if (message.type === 'hello') {
        if (agent) return
        agent = agents.connect(message.client, message.folder)
        if (!agent) {
          socket.destroy()
          return
        }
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
  listenAsOwners(server, newAddress(path), path)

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
