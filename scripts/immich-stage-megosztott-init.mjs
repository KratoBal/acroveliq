#!/usr/bin/env node
// STAGE IMMICH ONLY (task os-mediatar-stage-megosztott-album, acrobot 68372). Gives the stage Immich the SAME permission shape as live:
// the OS business account owns NOTHING and only sees one album that an OWNER account shared with it, read-only. Live has exactly this
// shape (the business account sees "Mediatar proba", 93 pictures, owns none), the stage did not (its OS key belongs to the account that
// owns the pictures), so the empty-search fault of 2026-12-07 could not show up on the stage.
//
//   node immich-stage-megosztott-init.mjs --base http://100.88.199.87:3130 \
//     --token-file /home/marveen/marveen/store/tokens/acrobot.token \
//     --images /home/marveen/marveen/agents/nautilus/immich-stage/probakepek \
//     --report /home/marveen/marveen/agents/murena/exchange-out/mediatar-stage-2026-12-07/megosztott-init.json [--apply]
//
// Without --apply it only reads and says what it would do. With --apply, idempotently:
//   1. reads the stage admin password from the Vault (IMMICH_STAGE_ADMIN_PASSWORD, made by nautilus's immich-stage-init.mjs);
//   2. creates two accounts, each password stored in the Vault FIRST: an OWNER (IMMICH_STAGE_OWNER_PASSWORD) and a BUSINESS account
//      (IMMICH_STAGE_BUSINESS_PASSWORD) that never uploads anything;
//   3. the owner uploads FIVE of the synthetic test pictures (no real photo, person or customer), puts them in the album
//      "Megosztott proba", and shares it with the business account as viewer (read only);
//   4. the business account gets an API key with the same seven permissions as the NAS key, its secret goes to the Vault as
//      IMMICH_STAGE_OS_SHARED_API_KEY, and the key proves the shape: the album is listed, a search WITHOUT an album finds 0, a search
//      WITH the album finds 5, a thumbnail of a shared picture answers 200;
//   5. writes a report (no secret in it).
// The existing stage key (IMMICH_STAGE_OS_API_KEY, the admin's) is NOT touched. To use the new shape the stage OS API's Immich key
// environment variable is pointed at IMMICH_STAGE_OS_SHARED_API_KEY and the API redeployed; pointing it back restores the old shape.
// No secret is printed or written to the report.

import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const APPLY = args.includes("--apply");
const BASE = (opt("--base") ?? "").replace(/\/+$/, "");
const TOKEN_FILE = opt("--token-file");
const IMAGES = opt("--images");
const REPORT = opt("--report");
const DASHBOARD = opt("--dashboard") ?? "http://localhost:3420";
if (!BASE || !TOKEN_FILE || !IMAGES || !REPORT) {
  console.error("usage: --base URL --token-file F --images DIR --report F [--apply]");
  process.exit(2);
}

const ADMIN_EMAIL = "stage-admin@immich-stage.invalid";
const OWNER_EMAIL = "stage-tulajdonos@immich-stage.invalid";
const BUSINESS_EMAIL = "stage-uzleti@immich-stage.invalid";
const VAULT_ADMIN = "IMMICH_STAGE_ADMIN_PASSWORD";
const VAULT_OWNER = "IMMICH_STAGE_OWNER_PASSWORD";
const VAULT_BUSINESS = "IMMICH_STAGE_BUSINESS_PASSWORD";
const VAULT_KEY = "IMMICH_STAGE_OS_SHARED_API_KEY";
const KEY_NAME = "acropora-os-stage-megosztott";
const KEY_PERMISSIONS = [
  "asset.read",
  "asset.view",
  "asset.download",
  "album.read",
  "sharedLink.read",
  "sharedLink.create",
  "sharedLink.delete",
];
const ALBUM_NAME = "Megosztott proba";
const PICTURES = 5;

const dashboardToken = readFileSync(TOKEN_FILE, "utf8").trim();
const say = (line) => console.log(line);
function fail(step, detail) {
  console.error(`FAIL ${step}: ${detail}`);
  process.exit(1);
}

async function immich(step, method, path, { auth, json, form, okStatuses = [] } = {}) {
  const headers = { accept: "application/json" };
  if (auth?.bearer) headers.authorization = `Bearer ${auth.bearer}`;
  if (auth?.key) headers["x-api-key"] = auth.key;
  let body;
  if (json !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(json);
  } else if (form) body = form;
  let res;
  try {
    res = await fetch(`${BASE}/api${path}`, { method, headers, body, signal: AbortSignal.timeout(60_000) });
  } catch (error) {
    fail(step, `${method} ${path} unreachable (${error?.name})`);
  }
  const text = await res.text();
  if (!res.ok && !okStatuses.includes(res.status)) fail(step, `${method} ${path} HTTP ${res.status}: ${text.slice(0, 300)}`);
  return { status: res.status, body: text && text.startsWith("{") || text.startsWith("[") ? JSON.parse(text) : text };
}
const call = async (...a) => (await immich(...a)).body;

async function vaultRead(id) {
  const res = await fetch(`${DASHBOARD}/api/vault/${encodeURIComponent(id)}`, {
    headers: { authorization: `Bearer ${dashboardToken}` },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${id} read HTTP ${res.status}`);
  return (await res.json()).value ?? null;
}
async function vaultGet(id) {
  try {
    return await vaultRead(id);
  } catch (error) {
    fail("vault-read", error.message);
  }
}
async function vaultSet(id, label, value) {
  const res = await fetch(`${DASHBOARD}/api/vault`, {
    method: "POST",
    headers: { authorization: `Bearer ${dashboardToken}`, "content-type": "application/json" },
    body: JSON.stringify({ id, label, value }),
  });
  if (!res.ok) throw new Error(`${id} HTTP ${res.status}`);
  if ((await vaultRead(id)) !== value) throw new Error(`${id} read-back differs`);
}

// --- 0. read-only facts -------------------------------------------------------------------------------------------
const ping = await call("ping", "GET", "/server/ping");
if (ping?.res !== "pong") fail("ping", JSON.stringify(ping));
const adminPassword = await vaultGet(VAULT_ADMIN);
if (!adminPassword) fail("admin", `${VAULT_ADMIN} is not in the Vault: run nautilus's immich-stage-init.mjs first`);
const adminLogin = await call("admin-login", "POST", "/auth/login", { json: { email: ADMIN_EMAIL, password: adminPassword } });
const admin = { bearer: adminLogin.accessToken };
const users = await call("users", "GET", "/admin/users", { auth: admin });
const manifest = JSON.parse(readFileSync(join(IMAGES, "manifest.json"), "utf8")).slice(0, PICTURES);
const have = (email) => users.find((u) => u.email === email);
if (!APPLY) {
  say(`plan: owner ${have(OWNER_EMAIL) ? "present" : "create"}, business ${have(BUSINESS_EMAIL) ? "present" : "create"}, ${manifest.length} pictures uploaded by the owner into "${ALBUM_NAME}", shared read-only with the business account, business API key ${KEY_NAME} (Vault ${VAULT_KEY})`);
  say("dry run: nothing written (add --apply)");
  process.exit(0);
}

// --- 1. the two accounts (the password is in the Vault BEFORE the account exists) ---------------------------------
async function ensureUser(email, name, vaultId, label) {
  let user = have(email);
  let password = await vaultGet(vaultId);
  if (!user) {
    if (!password) {
      password = randomBytes(24).toString("base64url");
      try {
        await vaultSet(vaultId, label, password);
      } catch (error) {
        fail("vault-write", `${error.message}; ${email} not created, nothing left behind`);
      }
      say(`vault: ${vaultId} stored`);
    }
    user = await call("user-create", "POST", "/admin/users", {
      auth: admin,
      json: { email, name, password, shouldChangePassword: false },
    });
    say(`account created: ${email}`);
  } else if (!password) {
    fail("user", `${email} exists but ${vaultId} is not in the Vault`);
  }
  const login = await call("login", "POST", "/auth/login", { json: { email, password } });
  return { id: user.id, auth: { bearer: login.accessToken } };
}
const owner = await ensureUser(OWNER_EMAIL, "Stage tulajdonos", VAULT_OWNER, "Immich stage test instance, owner account password");
const business = await ensureUser(BUSINESS_EMAIL, "Stage uzleti fiok", VAULT_BUSINESS, "Immich stage test instance, business account password");

// --- 2. the owner's pictures and the shared album -------------------------------------------------------------------
const assetIds = [];
let uploaded = 0;
for (const item of manifest) {
  const name = `megosztott-${item.file}`;
  const found = await call("search", "POST", "/search/metadata", { auth: owner.auth, json: { originalFileName: name, size: 5 } });
  let id = found.assets.items.find((a) => a.originalFileName === name)?.id;
  if (!id) {
    const form = new FormData();
    form.set("assetData", new Blob([readFileSync(join(IMAGES, item.file))], { type: "image/jpeg" }), basename(name));
    form.set("fileCreatedAt", item.takenAt);
    form.set("fileModifiedAt", item.takenAt);
    form.set("filename", name);
    id = (await call("upload", "POST", "/assets", { auth: owner.auth, form })).id;
    uploaded += 1;
  }
  await call("describe", "PUT", `/assets/${id}`, { auth: owner.auth, json: { description: `Megosztott album: ${item.description}` } });
  assetIds.push(id);
}
say(`owner pictures: ${assetIds.length} present, ${uploaded} uploaded now`);

const ownerAlbums = await call("albums", "GET", "/albums", { auth: owner.auth });
// v3.4.2's album list has no ownerId: this is the OWNER's own list, and a name match is enough (a first version matched on ownerId,
// found nothing, and made a second album on the rerun: found and deleted 2026-12-07)
let album = ownerAlbums.find((a) => a.albumName === ALBUM_NAME);
if (!album) {
  album = await call("album", "POST", "/albums", {
    auth: owner.auth,
    json: {
      albumName: ALBUM_NAME,
      assetIds,
      description: "Szintetikus tesztkepek, megosztva az uzleti fiokkal (elesben is igy lat az OS)",
      albumUsers: [{ userId: business.id, role: "viewer" }],
    },
  });
  say(`album created and shared (viewer): ${ALBUM_NAME}`);
} else if (!(album.albumUsers ?? []).some((u) => u.user?.id === business.id && u.role === "viewer")) {
  // Immich answers 400 when the account is already on the album (for instance with another role). That is not a failure to pass over in
  // silence and not one to stop on blindly: read the album again and say what is true.
  const share = await immich("album-share", "PUT", `/albums/${album.id}/users`, {
    auth: owner.auth,
    json: { albumUsers: [{ userId: business.id, role: "viewer" }] },
    okStatuses: [400],
  });
  if (share.status !== 400) {
    say("album shared with the business account (viewer)");
  } else {
    const now = (await call("album-reread", "GET", `/albums/${album.id}`, { auth: owner.auth })).albumUsers ?? [];
    const entry = now.find((u) => u.user?.id === business.id);
    const said = (typeof share.body === "string" ? share.body : JSON.stringify(share.body)).slice(0, 200);
    if (entry?.role === "viewer") say(`album already shared with the business account (viewer): Immich answered 400 to the repeat (${said}), the share is as it should be`);
    else if (entry)
      fail("album-share", `the business account is already on the album "${ALBUM_NAME}" as '${entry.role}', not as viewer: change its role to viewer or remove it from the album in Immich, then rerun. Immich said: ${said}`);
    else fail("album-share", `Immich refused to share the album "${ALBUM_NAME}" with the business account (HTTP 400) and the account is NOT on the album: ${said}`);
  }
}

// --- 3. the business account's API key ---------------------------------------------------------------------------------
async function keyStatus(key) {
  try {
    const res = await fetch(`${BASE}/api/search/metadata`, {
      method: "POST",
      headers: { "x-api-key": key, "content-type": "application/json" },
      body: JSON.stringify({ size: 1 }),
      signal: AbortSignal.timeout(30_000),
    });
    return res.status;
  } catch {
    return 0;
  }
}
const samePermissions = (key) => [...(key.permissions ?? [])].sort().join() === [...KEY_PERMISSIONS].sort().join();
const keys = await call("keys", "GET", "/api-keys", { auth: business.auth });
const existing = keys.filter((k) => k.name === KEY_NAME);
const stored = await vaultGet(VAULT_KEY);
let replaceReason = null;
if (existing.length === 0) replaceReason = "missing";
else if (existing.length > 1) replaceReason = `${existing.length} keys with this name`;
else if (!samePermissions(existing[0])) replaceReason = "permissions differ from the agreed list";
else if (!stored) replaceReason = "its secret is not in the Vault";
else {
  const status = await keyStatus(stored);
  if (status === 401 || status === 403) replaceReason = `the Vault secret is refused (HTTP ${status})`;
  else if (status !== 200) fail("key-check", `search with the Vault key answered HTTP ${status}`);
}
if (!replaceReason) {
  say(`api key ${KEY_NAME} is in order, left alone`);
} else {
  for (const key of existing) await call("key-delete", "DELETE", `/api-keys/${key.id}`, { auth: business.auth });
  const created = await call("key-create", "POST", "/api-keys", { auth: business.auth, json: { name: KEY_NAME, permissions: KEY_PERMISSIONS } });
  try {
    await vaultSet(VAULT_KEY, "Immich stage test instance, business account OS key (shared album only)", created.secret);
  } catch (error) {
    const undone = (await immich("key-undo", "DELETE", `/api-keys/${created.id}`, { auth: business.auth, okStatuses: [400, 401, 403, 404, 500] })).status < 300;
    fail("vault-write", `${error.message}; ${undone ? "the new key was deleted again, rerun after fixing the Vault" : "deleting the new key ALSO failed; the next run replaces it"}`);
  }
  say(`vault: ${VAULT_KEY} stored (${replaceReason})`);
}

// --- 4. the shape, measured with the business key itself ----------------------------------------------------------
const osKey = await vaultGet(VAULT_KEY);
if (!osKey) fail("shape", `${VAULT_KEY} missing from the Vault`);
const as = { key: osKey };
const listed = await call("shape-albums", "GET", "/albums", { auth: as });
const shared = listed.find((a) => a.albumName === ALBUM_NAME);
const noAlbum = await call("shape-search-own", "POST", "/search/metadata", { auth: as, json: { size: 50 } });
const withAlbum = shared
  ? await call("shape-search-album", "POST", "/search/metadata", { auth: as, json: { size: 50, albumIds: [shared.id] } })
  : null;
// the thumbnail is made by a background job after the upload (concurrency 1 on the stage): 404 until it exists, so ask again for up to
// two minutes before calling it a failure
let thumb = null;
if (withAlbum?.assets.items[0]) {
  for (let attempt = 0; attempt < 24; attempt += 1) {
    thumb = (await immich("shape-thumbnail", "GET", `/assets/${withAlbum.assets.items[0].id}/thumbnail?size=thumbnail`, { auth: as, okStatuses: [400, 403, 404] })).status;
    if (thumb === 200) break;
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
}
const shape = {
  albumListed: Boolean(shared),
  searchWithoutAlbumItems: noAlbum.assets.items.length,
  searchWithAlbumItems: withAlbum?.assets.items.length ?? null,
  thumbnailThroughSharedAlbumStatus: thumb,
};
say(`shape: ${JSON.stringify(shape)}`);
const ok = shape.albumListed && shape.searchWithoutAlbumItems === 0 && shape.searchWithAlbumItems === assetIds.length && thumb === 200;
writeFileSync(
  REPORT,
  JSON.stringify(
    {
      measuredAt: new Date().toISOString(),
      base: BASE,
      owner: { email: OWNER_EMAIL, id: owner.id, pictures: assetIds.length },
      business: { email: BUSINESS_EMAIL, id: business.id, ownsPictures: shape.searchWithoutAlbumItems },
      album: ALBUM_NAME,
      sharedAs: "viewer",
      osKeyName: KEY_NAME,
      osKeyPermissions: KEY_PERMISSIONS,
      vaultIds: [VAULT_OWNER, VAULT_BUSINESS, VAULT_KEY],
      shape,
      shapeAsLive: ok,
    },
    null,
    2,
  ) + "\n",
);
say(`report: ${REPORT}`);
if (!ok) fail("shape", "the stage does not have the live shape (see the report)");
say("OK");
