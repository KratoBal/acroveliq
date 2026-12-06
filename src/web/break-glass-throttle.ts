// The owner's channel gets at most ONE notice per caller per window about refused break-glass password resets (B61
// follow-up, barracuda's suggestion with the #482 review; acrobot 67742). A token that keeps trying (an injected agent in
// a loop) would otherwise flood the channel and bury the one message that matters. Nothing is lost: the config log keeps
// every attempt (auth.ts logs before it asks here), and the attempts refused inside a window are counted and sent as ONE
// summary when the window ends, even if no further attempt comes.
import { logger } from '../logger.js'

export const BREAK_GLASS_NOTICE_WINDOW_MS = 10 * 60 * 1000
// The callers are server-side identities (an agent's token name, or the shared token), not request text; the cap only
// keeps a misbehaving caller set from growing the map without bound.
const MAX_CALLERS = 100

interface WindowState {
  suppressed: number
  timer: ReturnType<typeof setTimeout>
}

const windows = new Map<string, WindowState>()

/**
 * Decide whether this refused attempt is announced now. The first attempt of a caller opens a window and is sent at
 * once; later ones inside it are only counted. When the window closes with a count, `summary(caller, n)` is sent.
 */
export function breakGlassNotice(caller: string, send: () => void, summary: (caller: string, suppressed: number) => void): boolean {
  const open = windows.get(caller)
  if (open) {
    open.suppressed++
    return false
  }
  if (windows.size >= MAX_CALLERS) {
    // never silent: past the cap every attempt is announced, as before the throttle
    logger.warn({ callers: windows.size }, 'break-glass notice throttle: caller cap reached, sending without throttling')
    send()
    return true
  }
  const state: WindowState = {
    suppressed: 0,
    timer: setTimeout(() => {
      windows.delete(caller)
      if (state.suppressed > 0) summary(caller, state.suppressed)
    }, BREAK_GLASS_NOTICE_WINDOW_MS),
  }
  state.timer.unref?.()
  windows.set(caller, state)
  send()
  return true
}

export function _resetBreakGlassThrottleForTest(): void {
  for (const s of windows.values()) clearTimeout(s.timer)
  windows.clear()
}
