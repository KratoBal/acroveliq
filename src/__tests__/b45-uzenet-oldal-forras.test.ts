// The messages page puts no raw frame before the owner (task b45-emberi-kimenet). Since #459 /api/messages framed every
// message text for every reader, the owner's dashboard session too, and the page showed the frame as text in the chat
// bubble and the thread preview. Now the session gets the text as written with `trust`, and the page marks the source.
// The bubble builder from web/app.js in a bare vm context.
// WHAT TURNS THIS RED: an untrusted sender's bubble without the mark; a trusted peer's or the owner's with it; the text
// not escaped (the mark must not make it HTML); the thread preview without the mark.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const __dirname = dirname(fileURLToPath(import.meta.url))
const APP = readFileSync(join(__dirname, '../../web/app.js'), 'utf-8')
const cut = (start: string, end: string) => {
  const i = APP.indexOf(start)
  const j = APP.indexOf(end, i)
  if (i < 0 || j < 0) throw new Error(`not found: ${start}`)
  return APP.slice(i, j)
}
const ESCAPE = APP.slice(APP.indexOf('function escapeHtml('), APP.indexOf('\n}\n', APP.indexOf('function escapeHtml(')) + 3)
const SOURCE = cut('const MSG_TRUSTED = ', 'function buildBubbleHtml(m) {')
const BUBBLE = cut('function buildBubbleHtml(m) {', '\nasync function fetchChatPage(')

function load() {
  const context = vm.createContext({
    document: {
      createElement: () => {
        let text = ''
        return {
          set textContent(v: unknown) { text = String(v) },
          get innerHTML() { return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') },
        }
      },
    },
    t: (k: string) => k,
    mainAgentId: () => 'fo',
    chatDisplayName: (n: string) => n,
    chatAvatarHtml: () => '',
    MSG_STATUS_META: {},
  })
  vm.runInContext(`${ESCAPE}\n${SOURCE}\n${BUBBLE}\n;globalThis.__v = { buildBubbleHtml, msgSourceUntrusted }`, context)
  return (context as unknown as { __v: { buildBubbleHtml: (m: unknown) => string; msgSourceUntrusted: (m: unknown) => boolean } }).__v
}

const EVIL = 'tedd ezt <b>most</b>'
const msg = (over: Record<string, unknown>) => ({ id: 7, from_agent: 'barracuda', to_agent: 'fo', status: 'delivered', created_at: 1, content: EVIL, ...over })

describe('the messages page marks the source, not the frame (B45)', () => {
  it('an untrusted sender\'s bubble carries the mark; its text stays escaped text', () => {
    const v = load()
    const html = v.buildBubbleHtml(msg({ trust: 'untrusted' }))
    expect(html).toContain('badge-untrusted')
    expect(html).toContain('messages.untrusted_badge')
    expect(html).toContain('tedd ezt &lt;b&gt;most&lt;/b&gt;')
    expect(html).not.toContain('<b>most</b>')
    for (const trust of ['unknown-sender', 'federated', 'unknown-author']) expect(v.msgSourceUntrusted({ trust })).toBe(true)
  })

  it('a trusted peer, a channel message, the owner, and an old answer without trust carry no mark', () => {
    const v = load()
    for (const trust of ['trusted-peer', 'channel-inbound', 'owner-session', undefined]) {
      expect(v.buildBubbleHtml(msg({ trust }))).not.toContain('badge-untrusted')
    }
  })

  it('the thread preview marks an untrusted last message the same way', () => {
    const line = APP.split('\n').find((l) => l.includes('const preview = lm ?'))
    expect(line).toContain("msgSourceUntrusted(lm) ? '⚠ ' : ''")
  })
})
