import { json } from '../http-helpers.js'
import { queryAuditLog, type AuditSource } from '../../db.js'
import { getEffectiveSettingValue } from '../../settings-store.js'
import { storedTrust } from '../stored-trust.js'
import { presentRowText } from '../../row-provenance.js'
import type { RouteContext } from './types.js'

const VALID_SOURCES = new Set<AuditSource>(['config', 'idea', 'store', 'diary'])

export async function tryHandleAuditLog(ctx: RouteContext): Promise<boolean> {
  const { req, res, path, method } = ctx

  if (path !== '/api/audit-log' || method !== 'GET') return false

  const url = new URL(req.url ?? '/', `http://localhost`)
  const params = url.searchParams

  // Source filter: comma-separated, defaults to all sources.
  const sourceParam = params.get('source') ?? ''
  const sources: AuditSource[] = sourceParam
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s): s is AuditSource => VALID_SOURCES.has(s as AuditSource))

  // Time range (unix seconds).
  const fromParam = params.get('from')
  const toParam = params.get('to')
  const from = fromParam ? parseInt(fromParam, 10) : undefined
  const to = toParam ? parseInt(toParam, 10) : undefined

  if (from !== undefined && isNaN(from)) {
    json(res, { error: 'Invalid "from" parameter' }, 400)
    return true
  }
  if (to !== undefined && isNaN(to)) {
    json(res, { error: 'Invalid "to" parameter' }, 400)
    return true
  }

  // Free-text search.
  const q = (params.get('q') ?? '').trim() || undefined

  // Agent filter (meaningful for diary source; silently ignored for others).
  const agent = (params.get('agent') ?? '').trim() || undefined

  // Per-request limit, capped at registry max.
  const maxEntries = Number(getEffectiveSettingValue('AUDIT_LOG_MAX_ENTRIES'))
  const limitParam = params.get('limit')
  const limit = limitParam ? Math.min(parseInt(limitParam, 10), maxEntries) : Math.min(200, maxEntries)

  if (isNaN(limit) || limit < 1) {
    json(res, { error: 'Invalid "limit" parameter' }, 400)
    return true
  }

  // B45: the diary entries are daily log rows and memory rows: a token reader gets the text framed when the recorded writer
  // is not trusted (row-provenance.ts); config, idea and store entries carry no free text a writer chose
  const trust = storedTrust.make()
  const frame = ctx.auth?.kind === 'token'
  const entries = queryAuditLog({ sources, from, to, q, agent, limit }).map((e) => {
    if (e.source !== 'diary' || typeof e.agent_id !== 'string') return e
    return presentRowText({ ...e, agent_id: e.agent_id }, e.entry_type === 'memory' ? 'memory' : 'daily-log', ['content', 'keywords'], trust, frame)
  })
  const framedCount = entries.filter((e) => 'provenance' in e && (e as { provenance: { framed: boolean } }).provenance.framed).length
  if (framedCount > 0) res.setHeader('X-Stored-Text-Framed', String(framedCount))
  json(res, { entries, total: entries.length })
  return true
}
