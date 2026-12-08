#!/usr/bin/env python3
"""Shared config + secret-safe credential loader for a generic IMAP/SMTP mailbox.

All deployment-specific values (mailbox address, vault key, mail hosts) are
config-driven via env / the project .env, with empty or generic defaults --
nothing operator-specific is baked into the repo. The mailbox password lives
ONLY in the vault and is fetched at runtime via the dashboard vault API; it is
never written to disk or printed.
"""
import json, os, urllib.error, urllib.request
from pathlib import Path

# Project root = scripts/support-mail/lib.py -> two levels up. Never hardcode it.
ROOT = Path(__file__).resolve().parents[2]


def _env(key: str, default: str = "") -> str:
    """env var, else the project .env, else default. No operator data in code."""
    v = os.environ.get(key)
    if v:
        return v
    envf = ROOT / ".env"
    if envf.exists():
        for line in envf.read_text().splitlines():
            line = line.strip()
            if line.startswith(key + "="):
                return line[len(key) + 1:].strip().strip('"').strip("'")
    return default


# Mailbox + credentials (empty default -> configure per install in .env).
EMAIL = _env("SUPPORT_MAILBOX")
VAULT_KEY = _env("SUPPORT_VAULT_KEY")

# Mail provider endpoints (generic defaults; override per provider in .env).
IMAP_HOST = _env("SUPPORT_IMAP_HOST", "imap.hostinger.com")
IMAP_PORT = int(_env("SUPPORT_IMAP_PORT", "993"))
SMTP_HOST = _env("SUPPORT_SMTP_HOST", "smtp.hostinger.com")
SMTP_PORT = int(_env("SUPPORT_SMTP_PORT", "465"))  # implicit TLS/SSL

FROM_NAME = _env("SUPPORT_FROM_NAME", "Support")
# Outgoing From address; may differ from the login mailbox (e.g. a product
# alias hosted on a primary account). Defaults to the login address.
FROM_ADDRESS = _env("SUPPORT_FROM_ADDRESS") or EMAIL
WEB_PORT = _env("WEB_PORT", "3420")


# The environment variable a LAUNCHER outside the fleet may put the password in (a future dedicated service user, say): used as it is. The fleet's
# own agents do not set it: they read the vault over HTTP below, where the decision is per agent and secret id and shows in the decision log.
PASSWORD_ENV = "SUPPORT_MAILBOX_PASSWORD"


def password() -> str:
    if not EMAIL or not VAULT_KEY:
        raise RuntimeError(
            "support mailbox not configured: set SUPPORT_MAILBOX and SUPPORT_VAULT_KEY in .env"
        )
    value = os.environ.get(PASSWORD_ENV, "")
    if value:
        # a launcher that binds `vault:<id>` and could not resolve it leaves that plain text behind: that is no password
        if value.startswith("vault:"):
            raise RuntimeError("support mailbox password not found in vault (the launcher left the reference unresolved)")
        return value
    # the caller's own token through the shared resolver (Security Baseline B3), not the shared store/.dashboard-token
    import sys
    sys.path.insert(0, str(ROOT / "scripts" / "lib"))
    from dashboard_token import read_token
    tok = read_token(str(ROOT))
    req = urllib.request.Request(
        f"http://localhost:{WEB_PORT}/api/vault/{VAULT_KEY}",
        headers={"Authorization": "Bearer " + tok},
    )
    try:
        pw = json.load(urllib.request.urlopen(req, timeout=10)).get("value", "")
    except urllib.error.HTTPError as exc:
        # said as what it is: the vault decides per agent and secret id (P0-1), so a refusal is a list line to ask for, not "not found"
        raise RuntimeError(f"support mailbox password: the vault answered HTTP {exc.code} for the configured SUPPORT_VAULT_KEY") from None
    if not pw:
        raise RuntimeError("support mailbox password not found in vault")
    return pw
