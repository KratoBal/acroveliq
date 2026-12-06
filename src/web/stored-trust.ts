// The trust context every stored-text READ asks (Security Baseline B45): the same decision the message router
// makes for a sender, from the TRUSTED security profile (agent-message-wrap.ts, team-trust.ts). One object, shared
// by the memory reads (`/api/memories`, `/api/recall`) and replaceable in a test.

import { MAIN_AGENT_ID } from '../config.js'
import type { StoredTextTrustContext } from '../stored-text-trust.js'
import { isKnownAgent } from './agent-config.js'
import { agentReadsWeb } from './agent-team.js'

export const storedTrust = {
  make: (): StoredTextTrustContext => ({ mainAgentId: MAIN_AGENT_ID, isKnownAgent, readsWeb: agentReadsWeb }),
}
