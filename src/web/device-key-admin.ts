// Who may issue and revoke a DEVICE KEY (Security Baseline B3, task b3-eszkoz-kulcs-kiado).
//
// A device key is a new, own-named identity with the D column's rights (it reads everything and makes the usual
// writes), and the pairing route also adds an SSH line to authorized_keys. Handing that out is therefore not for
// every credential the old `token` kind covered: ANY agent's token, a web-reading agent's included, could issue
// one, and the key would then write as `device:<name>`, outside the agent's trust profile and outside the stored
// text framing (B45): an identity laundering path (barracuda, #475).
//
// THE OWNER'S DECISION (Balázs, 2026-12-06 20:29:47 UTC, Eldöntendő szál, msg 1579233418913513644, "b"): a device key is issued
// and revoked ONLY from the logged-in dashboard (the session), the main agent's token included. No agent credential does it:
// not the main agent's, not another agent's (a web reader's among them), not the shared token (it names nobody), not a device,
// not a federation peer. Listing the keys (GET) is not covered here: it shows names and times, no secret.
//
// Held in the handler in EVERY access mode (not left to the matrix, which only logs in `naplo`).

import type { RouteContext } from './routes/types.js'

export function deviceKeyAdminAllowed(auth: RouteContext['auth']): auth is NonNullable<RouteContext['auth']> {
  return auth?.kind === 'session'
}
