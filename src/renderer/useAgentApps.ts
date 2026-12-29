import { useEffect, useState } from 'react'
import type { AgentApp } from '../shared/types.ts'

/** The agent programs on this computer, and a way to connect any of them. */
export function useAgentApps() {
  const [apps, setApps] = useState<AgentApp[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    void window.browser.agentApps().then(setApps)
  }, [])

  /** One after the other: a program that fails does not stop the rest. */
  const connect = async (chosen: readonly AgentApp[]): Promise<void> => {
    const problems: string[] = []
    for (const app of chosen) {
      setBusy(app.id)
      try {
        await window.browser.connectAgentApp(app.id)
      } catch (reason) {
        problems.push(`${app.name}: ${reason instanceof Error ? reason.message : String(reason)}`)
      }
      setApps(await window.browser.agentApps())
    }
    setError(problems.join('\n'))
    setBusy(null)
  }

  const pending = (apps ?? []).filter((app) => !app.connected)
  return { apps, pending, busy, error, connect }
}
