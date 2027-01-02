import { chmodSync, rmSync, statSync } from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import { dirname } from 'node:path'
import { onMessages } from '../../shared/lines.ts'
import {
  CALL_FAILED,
  refusal,
  TO_BROWSER,
  type FromBrowser,
  type ToBrowser,
  type ToolResult,
} from '../../shared/tools.ts'
import { codeOf } from '../error-code.ts'
import { newAddress } from './address.ts'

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

export type AgentHello = Omit<Extract<ToBrowser, { type: 'hello' }>, 'type'>

export interface AgentLink {
  /** Answers what is still being asked with `why`, and closes the socket. */
  drop: (why: string) => void
}

/** What the browser does with one connection. */
export interface AgentSession {
  name: (name: string | null) => void
  call: (tool: string, input: unknown) => Promise<ToolResult>
  /** `leaving`: false when the browser stops listening. */
  close: (leaving: boolean) => void
}

/**
 * Listens for the connectors that agents start. Web pages can never reach it, and neither can
 * other users. The caller must be the only instance.
 */
export function listenForAgents(
  path: string,
  /** Takes a new connection; null when no one does, and it is then closed. */
  open: (hello: AgentHello, link: AgentLink) => AgentSession | null,
): () => void {
  const sockets = new Map<Socket, AgentSession | null>()
  let disposed = false
  const serve = (socket: Socket): void => {
    if (disposed) {
      socket.destroy()
      return
    }
    sockets.set(socket, null)
    let session: AgentSession | null = null
    let dropped = false
    const asked = new Set<number>()
    const answer = (id: number, result: ToolResult): void => {
      if (!asked.delete(id) || disposed || socket.destroyed) return
      const message: FromBrowser = { id, result }
      socket.write(`${JSON.stringify(message)}\n`)
    }
    const link: AgentLink = {
      drop: (why) => {
        dropped = true
        for (const id of [...asked]) answer(id, refusal(why))
        socket.end(() => socket.destroy())
      },
    }
    socket.on('error', () => {
      // `close` always follows and does the cleaning.
    })
    socket.on('close', () => {
      sockets.delete(socket)
      if (!disposed) session?.close(true)
    })
    onMessages(socket, (raw) => {
      if (disposed || dropped) return
      // Any program of this user can write here. What does not parse ends this socket alone.
      const message = TO_BROWSER.parse(raw)
      if (message.type === 'hello') {
        if (session) return
        session = open(message, link)
        if (!session) {
          socket.destroy()
          return
        }
        sockets.set(socket, session)
        return
      }
      if (!session) return
      if (message.type === 'session') {
        session.name(message.name)
        return
      }
      const { id } = message
      asked.add(id)
      void session.call(message.tool, message.input).then(
        (result) => {
          answer(id, result)
        },
        (error: unknown) => {
          console.error('An agent call failed:', codeOf(error))
          answer(id, refusal(CALL_FAILED))
        },
      )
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
    for (const [socket, session] of active) {
      socket.destroy()
      session?.close(false)
    }
    server.close()
    cleanup()
  }
}
