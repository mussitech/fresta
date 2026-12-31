let sharedAudioContext: AudioContext | null = null

function getAudioContext(): AudioContext | null {
  if (typeof AudioContext === 'undefined') return null
  if (sharedAudioContext === null || sharedAudioContext.state === 'closed') {
    sharedAudioContext = new AudioContext()
  }
  return sharedAudioContext
}

/**
 * Plays a gentle, low-volume two-tone sine chime when an agent asks for the person's attention
 * while Fresta is already focused. Silently no-ops if WebAudio is unavailable or suspended.
 */
export function playSoftChime(): void {
  try {
    const ctx = getAudioContext()
    if (!ctx) return
    const play = (): void => {
      try {
        const now = ctx.currentTime
        const notes: readonly [freq: number, offset: number, duration: number, peak: number][] = [
          [587.33, 0, 0.22, 0.055],
          [880.0, 0.11, 0.28, 0.048],
        ]
        for (const [freq, offset, duration, peak] of notes) {
          const osc = ctx.createOscillator()
          const gain = ctx.createGain()
          osc.type = 'sine'
          osc.frequency.setValueAtTime(freq, now + offset)
          gain.gain.setValueAtTime(0.0001, now + offset)
          gain.gain.linearRampToValueAtTime(peak, now + offset + 0.014)
          gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + duration)
          osc.connect(gain)
          gain.connect(ctx.destination)
          osc.start(now + offset)
          osc.stop(now + offset + duration + 0.02)
        }
      } catch {
        // Never disrupt browser chrome if audio playback is blocked.
      }
    }
    if (ctx.state === 'suspended') {
      void ctx.resume().then(play, () => undefined)
    } else {
      play()
    }
  } catch {
    // Ignore WebAudio initialization errors in restricted environments.
  }
}
