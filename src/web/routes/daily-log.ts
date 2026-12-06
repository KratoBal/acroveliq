import { appendDailyLog, getDailyLog, getDailyLogDates } from '../../db.js'
import { MAIN_AGENT_ID } from '../../config.js'
import { readBody, json } from '../http-helpers.js'
import { writerOf } from '../stored-writer.js'
import { storedTrust } from '../stored-trust.js'
import { presentRowText } from '../../row-provenance.js'
import type { RouteContext } from './types.js'

export async function tryHandleDailyLog(ctx: RouteContext): Promise<boolean> {
  const { req, res, path, method, url } = ctx

  if (path === '/api/daily-log' && method === 'POST') {
    const body = await readBody(req)
    const data = JSON.parse(body.toString()) as { agent_id?: string; content: string }
    if (!data.content?.trim()) { json(res, { error: 'Content required' }, 400); return true }
    // B45: the WRITER is recorded from the credential; `agent_id` stays whose log it is (the body names it)
    appendDailyLog(data.agent_id || MAIN_AGENT_ID, data.content.trim(), writerOf(ctx, data.agent_id, 'daily-log.written_by'))
    json(res, { ok: true })
    return true
  }

  if (path === '/api/daily-log' && method === 'GET') {
    const agent = url.searchParams.get('agent') || MAIN_AGENT_ID
    const date = url.searchParams.get('date') || new Date().toISOString().split('T')[0]
    // B45: a token reader gets an entry framed when its recorded writer is not trusted (row-provenance.ts); the owner's
    // dashboard session gets it bare, with the provenance
    const trust = storedTrust.make()
    const frame = ctx.auth?.kind === 'token'
    const rows = getDailyLog(agent, date).map((r) => presentRowText(r, 'daily-log', ['content'], trust, frame))
    const framedCount = rows.filter((r) => r.provenance.framed).length
    if (framedCount > 0) res.setHeader('X-Stored-Text-Framed', String(framedCount))
    json(res, rows)
    return true
  }

  if (path === '/api/daily-log/dates' && method === 'GET') {
    const agent = url.searchParams.get('agent') || MAIN_AGENT_ID
    json(res, getDailyLogDates(agent))
    return true
  }

  return false
}
