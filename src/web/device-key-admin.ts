// Who may issue and revoke a DEVICE KEY (Security Baseline B3, task b3-eszkoz-kulcs-kiado).
//
// A device key is a new, own-named identity with the D column's rights (it reads everything and makes the usual
// writes), and the pairing route also adds an SSH line to authorized_keys. Handing that out is therefore not for
// every credential the old `token` kind covered: ANY agent's token, a web-reading agent's included, could issue
// one, and the key would then write as `device:<name>`, outside the agent's trust profile and outside the stored
// text framing (B45): an identity laundering path (barracuda, #475).
//
// Allowed: the owner's logged-in session, and the main agent's own token. Not allowed: another agent's token (a
// web reader's among them), the shared token (it names nobody: `legacy`), a device key, a federation peer.
// Listing the keys (GET) is not covered here: it shows names and times, no secret.

import { MAIN_AGENT_ID } from '../config.js'
import { tokenAgent } from './actor-claims.js'
import type { RouteContext } from './routes/types.js'

export function deviceKeyAdminAllowed(
  auth: RouteContext['auth'],
  mainAgentId: string = MAIN_AGENT_ID,
): auth is NonNullable<RouteContext['auth']> {
  if (auth === undefined) return false
  if (auth.kind === 'session') return true
  return auth.kind === 'token' && tokenAgent(auth) === mainAgentId
}
