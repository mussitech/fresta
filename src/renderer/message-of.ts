/** The browser's own words for a command that failed, without Electron's wrapping. */
export const messageOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replace(/^.*?'run': (Error: )?/, '')
