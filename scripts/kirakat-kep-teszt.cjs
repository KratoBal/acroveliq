#!/usr/bin/env node
// ANSWERS: Hogyan keszithet a tervezo agens (picasso) kepernyokepet a TESZT kirakatrol, es csak arrol.
//
// Balazs 2026-12-14 10:26:26 UTC (Acropora OS szal, msg 1581980683809849395, "Hogyne kaphatna"):
// Picasso read-only screenshot access to the test storefront, no login, no writes, no other site.
// The designer profile allows exactly this entry; it pins the host list before handing over to
// kirakat-kep.cjs, so the profile line cannot be widened by an argument. Same arguments:
//
//   node scripts/kirakat-kep-teszt.cjs <kimeneti-mappa> <szelessegek> <nev=url> [nev=url ...]
'use strict'
process.env.KIRAKAT_KEP_CSAK = 'shop-staging.acropora.hu'
// The caller must not choose which file is sent as stage basic auth: back to the default path.
delete process.env.STAGE_AUTH_FILE
require('./kirakat-kep.cjs')
