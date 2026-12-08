#!/usr/bin/env python3
"""Shared config + secret-safe credential loader for a generic IMAP/SMTP mailbox.

All deployment-specific values (mailbox address, vault key, mail hosts) are
config-driven via env / the project .env, with empty or generic defaults --
nothing operator-specific is baked into the repo. The mailbox password lives
ONLY in the vault and is resolved at runtime through the vault's env binding
(scripts/vault-env-wrapper.sh), NOT through the dashboard's vault HTTP API: it
is never written to disk or printed, and this tool needs no vault right of its
own on the HTTP side (P0-1: the vault's secret routes are decided per agent and
secret id; the support mailbox is a live outgoing service and stays off that list).
"""
import os, subprocess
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

# The environment variable the password arrives in: set already when this process was launched under scripts/vault-env-wrapper.sh
# (with `vault:<id>` in it), else bound for one child process below.
PASSWORD_ENV = "SUPPORT_MAILBOX_PASSWORD"


def password() -> str:
    if not EMAIL or not VAULT_KEY:
        raise RuntimeError(
            "support mailbox not configured: set SUPPORT_MAILBOX and SUPPORT_VAULT_KEY in .env"
        )
    reference = "vault:" + VAULT_KEY
    # 1. already in this process's environment (launched under the wrapper)
    value = os.environ.get(PASSWORD_ENV, "")
    # 2. else bind it for ONE child, through the wrapper, which resolves `vault:<id>` from the vault file. The child only prints it back to
    # this process; nothing is written to disk and nothing is printed from here.
    if not value:
        wrapper = ROOT / "scripts" / "vault-env-wrapper.sh"
        try:
            done = subprocess.run(
                ["bash", str(wrapper), "printenv", PASSWORD_ENV],
                env={**os.environ, PASSWORD_ENV: reference},
                capture_output=True, text=True, timeout=30,
            )
        except (OSError, subprocess.SubprocessError) as exc:
            raise RuntimeError(
                f"support mailbox password could not be resolved through scripts/vault-env-wrapper.sh ({type(exc).__name__})"
            ) from None
        if done.returncode != 0:
            raise RuntimeError(
                f"support mailbox password could not be resolved through scripts/vault-env-wrapper.sh (exit {done.returncode})"
            )
        value = done.stdout[:-1] if done.stdout.endswith("\n") else done.stdout
    # the wrapper leaves a reference it could not resolve (no such secret) as the plain `vault:<id>` text: that is NOT a password
    if not value or value.startswith("vault:"):
        raise RuntimeError("support mailbox password not found in vault")
    return value
