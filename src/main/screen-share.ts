import { desktopCapturer, shell, systemPreferences, type Streams, type WebContents } from 'electron'
import type { ShareChoice, ShareSource } from '../shared/permissions.ts'
import { HIDDEN } from './hidden.ts'
import { texts } from './language.ts'

const SCREEN_SETTINGS =
  'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'
/** There the system shows a list of its own, and tells nobody else what is open. */
const isWayland = process.platform === 'linux' && process.env['XDG_SESSION_TYPE'] === 'wayland'

const isBlocked = (): boolean =>
  process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('screen') !== 'granted'

/**
 * The screens and windows there are, with small pictures; null when the system has to be asked first.
 * shortcut: not the list of macOS, which in Electron 45 comes back each time a call adjusts the
 * picture and can crash after a tab was shared. Electron 46 has it fixed.
 */
export async function listSources(): Promise<ShareSource[] | null> {
  if (HIDDEN || isWayland || isBlocked()) return null
  const sources = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    thumbnailSize: { width: 320, height: 180 },
  })
  return sources
    .filter(({ thumbnail }) => !thumbnail.isEmpty())
    .map(({ id, name, thumbnail }) => ({ id, name, picture: thumbnail.toDataURL() }))
}

/** What the page gets; null when there is nothing to give. */
export async function streamsOf(
  choice: ShareChoice,
  pageOf: (tab: number) => Promise<WebContents | undefined>,
): Promise<Streams | null> {
  if (choice.type === 'source') return { video: { id: choice.id, name: choice.name } }
  if (choice.type === 'tab') {
    const frame = (await pageOf(choice.tab))?.mainFrame
    // The person goes on hearing the tab that they share.
    return frame ? { video: frame, audio: frame, enableLocalEcho: true } : null
  }
  if (HIDDEN) return null
  // On Wayland this opens the list, and brings only what was chosen there. On macOS it puts the
  // browser among the apps that the person can let see the screen.
  const [video] = await desktopCapturer.getSources({ types: ['screen', 'window'] })
  if (isBlocked()) {
    await shell.openExternal(SCREEN_SETTINGS)
    throw new Error(texts().permission.share.blocked)
  }
  return video ? { video } : null
}

/** Lets the page have these streams, and nothing else, through `allow`. */
export function give(page: WebContents, streams: Streams, allow: () => void): void {
  const { session } = page
  let taken = 0
  session.setDisplayMediaRequestHandler(({ audioRequested }, callback) => {
    taken++
    const { audio, ...silent } = streams
    callback(audioRequested && audio ? { ...silent, audio } : silent)
  })
  allow()
  // An older way of asking names a screen by itself, and gets it whatever the person chose. It does
  // not come through the handler, and nothing else tells it apart, so the page ends before it sees.
  if (taken === 0) page.forcefullyCrashRenderer()
  session.setDisplayMediaRequestHandler(null)
}
