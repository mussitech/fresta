import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { join, parse } from 'node:path'
import { app, type Session } from 'electron'
import { texts } from '../language.ts'
import type { Agent } from './agents.ts'

function freePath(folder: string, name: string): string {
  const { name: stem, ext } = parse(name)
  let path = join(folder, `${stem}${ext}`)
  for (let count = 2; existsSync(path); count++) path = join(folder, `${stem} ${count}${ext}`)
  return path
}

/** Saves what agents download without asking; the person's own downloads still ask where. */
export function saveAgentDownloads(
  session: Session,
  agentOf: (tab: number) => Agent | undefined,
): void {
  const reserved = new Set<string>()
  session.on('will-download', (_event, item, page) => {
    const agent = agentOf(page.id)
    if (!agent) return
    const folder = join(app.getPath('downloads'), 'Fresta')
    mkdirSync(folder, { recursive: true })
    let path = freePath(folder, item.getFilename())
    // Two downloads can start before the first file exists.
    while (reserved.has(path)) path = freePath(folder, `${Date.now()} ${item.getFilename()}`)
    reserved.add(path)
    item.setSavePath(path)
    item.once('done', (_done, state) => {
      reserved.delete(path)
      if (state === 'completed') {
        agent.log('action', texts().log.downloaded(parse(path).base))
        agent.addDownload(realpathSync(path))
      } else agent.log('action', texts().log.downloadFailed(item.getFilename()))
    })
  })
}
