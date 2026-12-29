import type { Readable } from 'node:stream'

const MAX_LINE = 16 * 1024 * 1024

/** Reads one JSON message per line; a damaged or endless line ends the stream. */
export function onMessages(stream: Readable, handle: (message: unknown) => void): void {
  let pending = ''
  stream.setEncoding('utf8')
  stream.on('data', (chunk: string) => {
    const lines = (pending + chunk).split('\n')
    pending = lines.pop() ?? ''
    try {
      if (pending.length > MAX_LINE) throw new Error('Line too long')
      for (const line of lines) if (line) handle(JSON.parse(line))
    } catch (error) {
      stream.destroy(error instanceof Error ? error : new Error(String(error)))
    }
  })
}
