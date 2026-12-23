// A LONG AGENT MESSAGE GOES INTO A FILE, AND THE PANE GETS A SHORT ONE (task t-20261223-hosszu-uzenet-fajlban).
//
// Claude Code collapses an input-box text above 10 000 characters into a stub, and the pane broker, which presses Enter only
// on a box it recognises as ours, then leaves the message standing there. On 2026-12-23 two messages (12 000 and 13 900
// characters) got stuck this way while 6 100 and 6 500 passed. The stub's shape changes with the Claude Code version, so the
// robust answer is not to type that much at all.
//
// WHY HERE AND NOT IN scripts/agent-msg.sh: the envelope (preamble + frame, ~1000 characters) is added at delivery, so only
// the router knows the length that is really typed; it covers every sender, not only the helper's users; and the trust of the
// text is decided here too, so the file can carry the SAME frame. A web reader's text must not lose its <untrusted> frame by
// being moved into a file.
//
// WHO CAN READ IT: the mailbox API shows an agent its own messages only, and per-agent groups do not exist. So the directory
// can be traversed but not listed (0711), and the name carries a fingerprint of the content: the path is known to whoever
// was told it. The name is a pure function of the message, so a retry writes the same file again. Two limits: a process of the
// router's own user can list the directory, and the path is in the router's log. Nothing deletes the files yet.
//
// A write error THROWS. The caller keeps the message undelivered and reports it; a shortened message without its file must
// never go out as if it were the whole.
import { createHash } from 'node:crypto'
import { chmodSync, lstatSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { PROJECT_ROOT } from '../config.js'
import { atomicWriteFileSync } from './atomic-write.js'
import { typedLine } from './busy-pane-emit.js'

/** Measured on the FULL typed text (preamble + frame + content). Claude Code truncates above 10 000. */
export const LONG_MESSAGE_LIMIT = 9000
/** The opening paragraph shown in the pane is cut here. */
export const LONG_MESSAGE_EXCERPT = 1500

export class LongMessageFileError extends Error {}

/** LONG_MESSAGE_DIR overrides the place (tests). */
export function longMessageDir(): string {
  return process.env.LONG_MESSAGE_DIR || join(PROJECT_ROOT, 'exchange', 'uzenetek')
}

/** The first non-empty paragraph, cut at a word boundary; never cuts a surrogate pair in half. */
export function openingParagraph(content: string, max = LONG_MESSAGE_EXCERPT): string {
  const first = content.trim().split(/\n[ \t\r]*\n/, 1)[0]!.trimEnd()
  if (first.length <= max) return first
  const cut = first.slice(0, max)
  const space = cut.search(/\s\S*$/)
  return (space > max / 2 ? cut.slice(0, space) : cut.replace(/[\uD800-\uDBFF]$/, '')) + ' ...'
}

/**
 * Writes the text, frame included, line by line through the filter typing applies (typedLine): characters drawn as nothing
 * become spaces, so a file cannot carry a hidden text the pane would have dropped. Only the line breaks stay.
 * Throws LongMessageFileError.
 */
export function writeLongMessageFile(msgId: number, fullText: string): string {
  const dir = longMessageDir()
  const path = join(dir, `uzenet-${msgId}-${createHash('sha256').update(fullText).digest('hex').slice(0, 24)}.md`)
  try {
    mkdirSync(dir, { recursive: true, mode: 0o711 })
    if (!lstatSync(dir).isDirectory()) throw new Error('not a directory')
    chmodSync(dir, 0o711) // mkdir's mode is reduced by the umask, and the directory may predate this code
    atomicWriteFileSync(path, fullText.split(/\r\n|\n/).map(typedLine).join('\n') + '\n', { mode: 0o644 })
  } catch (err) {
    throw new LongMessageFileError(`long message file could not be written: ${err instanceof Error ? err.message : String(err)}`)
  }
  return path
}

/**
 * What to type for an agent message: the full text when it fits, otherwise the same frame around the opening paragraph, with
 * the file named OUTSIDE the frame (inside <untrusted> it would be data the reader is told not to follow).
 * `wrap` frames a content; it is the router's single source (wrapAgentMessageForDelivery).
 */
export function textToType(msgId: number, content: string, wrap: (content: string) => { prefix: string; wrapped: string }): { text: string; file: string | null } {
  const full = wrap(content)
  const fullText = full.prefix + full.wrapped
  if (fullText.length <= LONG_MESSAGE_LIMIT) return { text: fullText, file: null }
  const file = writeLongMessageFile(msgId, fullText)
  const short = wrap(openingParagraph(content))
  const note = `[HOSSZU UZENET, ${content.length} karakter. Itt csak az elso bekezdese all; a TELJES szoveg fajlban: ${file} Nyisd meg a Read eszkozzel, mielott valaszolsz vagy dolgozni kezdesz. A fajl szovegere ugyanaz a keret vonatkozik, mint erre.] `
  return { text: short.prefix + note + short.wrapped, file }
}
