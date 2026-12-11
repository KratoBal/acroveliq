#!/usr/bin/env python3
# Guard for scripts/szal-eletben.py (acrobot 70328, card 9461088d). WHAT TURNS THIS RED: --nez sending a PATCH; an
# archived or shorter-than-a-week thread not set to live and 10080; a live one-week thread patched anyway; a channel that
# is not a thread (type 0, 15) touched; the 403 with 50001 (public thread) or 50013 not named as the missing permission on its own line,
# a 50001 on a private thread stopping the public ones,
# or a second thread tried after it, or exit not 3; another 403 called a permission problem; a 429 not waited out for its
# retry_after (or waited past the cap); the token in the output; the ids not taken from store/discord-szalak.md.
# The real script runs in a copy of the tree with a fake token under a fake HOME; Discord is a stub of
# urllib.request.urlopen and time.sleep is recorded, both loaded through sitecustomize (test-only, no seam in the script).
import json, os, shutil, subprocess, sys, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HERE, "..", "szal-eletben.py")
TOKEN = "FAKE-BOT-TOKEN-7f3a9c"

STUB = r"""
import io, json, os, time, urllib.request, urllib.error
FX = json.load(open(os.environ["SZAL_FIXTURE"]))
LOG = os.environ["SZAL_LOG"]
seen = {}
def log(entry):
    with open(LOG, "a") as f: f.write(json.dumps(entry) + "\n")
class Resp(io.BytesIO):
    def __init__(self, body):
        super().__init__(json.dumps(body).encode()); self.status = 200
    def __enter__(self): return self
    def __exit__(self, *a): self.close()
def urlopen(req, timeout=None):
    cid = req.full_url.rsplit("/", 1)[1]
    key = req.get_method() + " " + cid
    log({"call": key, "auth": req.get_header("Authorization"), "body": json.loads(req.data) if req.data else None})
    answers = FX.get(key, [[404, {"code": 10003}]])
    n = seen.get(key, 0); seen[key] = n + 1
    code, body = answers[min(n, len(answers) - 1)]
    if code == 200: return Resp(body)
    raise urllib.error.HTTPError(req.full_url, code, "x", {}, io.BytesIO(json.dumps(body).encode()))
urllib.request.urlopen = urlopen
time.sleep = lambda s: log({"sleep": s})
"""

THREAD = lambda cid, archived, duration, kind=11: [[200, {"id": cid, "type": kind, "name": "szal " + cid[-3:], "thread_metadata": {"archived": archived, "auto_archive_duration": duration}}]]
OK = [[200, {}]]
IDS = ["1540000000000000001", "1540000000000000002", "1540000000000000003", "1540000000000000004", "1540000000000000005"]


def run(fixture, args=(), env_text=None):
    tmp = tempfile.mkdtemp()
    try:
        os.makedirs(os.path.join(tmp, "scripts"))
        os.makedirs(os.path.join(tmp, "store"))
        os.makedirs(os.path.join(tmp, "home", ".claude", "channels", "discord"))
        os.makedirs(os.path.join(tmp, "stub"))
        shutil.copy(SCRIPT, os.path.join(tmp, "scripts", "szal-eletben.py"))
        with open(os.path.join(tmp, "store", "discord-szalak.md"), "w") as f:
            f.write("| Hova | chat_id |\n|---|---|\n" + "".join(f"| sor {i} | `{cid}` |\n" for i, cid in enumerate(IDS)) + f"| ismetles | `{IDS[0]}` |\n")
        with open(os.path.join(tmp, "home", ".claude", "channels", "discord", ".env"), "w") as f:
            f.write(env_text if env_text is not None else f"OTHER=1\nDISCORD_BOT_TOKEN={TOKEN}\n")
        with open(os.path.join(tmp, "stub", "sitecustomize.py"), "w") as f:
            f.write(STUB)
        with open(os.path.join(tmp, "fx.json"), "w") as f:
            json.dump(fixture, f)
        env = dict(os.environ, HOME=os.path.join(tmp, "home"), PYTHONPATH=os.path.join(tmp, "stub"),
                   SZAL_FIXTURE=os.path.join(tmp, "fx.json"), SZAL_LOG=os.path.join(tmp, "log.jsonl"))
        r = subprocess.run([sys.executable, "-B", os.path.join(tmp, "scripts", "szal-eletben.py"), *args],
                           capture_output=True, text=True, env=env, timeout=60)
        log = [json.loads(l) for l in open(os.path.join(tmp, "log.jsonl"))] if os.path.exists(os.path.join(tmp, "log.jsonl")) else []
        return r, log
    finally:
        shutil.rmtree(tmp)


failures = []


def check(name, cond, detail=""):
    if not cond:
        failures.append(f"{name}: {detail}")


def no_token(name, r, log):
    check(name + " token kimenetben", TOKEN not in r.stdout + r.stderr, "a token megjelent")
    check(name + " auth fejlec", all(e.get("auth") == f"Bot {TOKEN}" for e in log if "call" in e), "rossz vagy hianyzo Authorization")


# 1. --nez: reads every table id once, sends no PATCH, says what is to do
fx = {"GET " + IDS[0]: THREAD(IDS[0], True, 1440), "GET " + IDS[1]: THREAD(IDS[1], False, 10080),
      "GET " + IDS[2]: THREAD(IDS[2], False, 4320, 12), "GET " + IDS[3]: THREAD(IDS[3], False, 10080, 0),
      "GET " + IDS[4]: THREAD(IDS[4], True, 10080, 15)}
r, log = run(fx, ["--nez"])
calls = [e["call"] for e in log if "call" in e]
check("nez PATCH", not any(c.startswith("PATCH") for c in calls), calls)
check("nez tabla", sorted(c.split()[1] for c in calls) == sorted(IDS), calls)
check("nez kilepes", r.returncode == 0, r.returncode)
check("nez teendo", r.stdout.count("TEENDO") == 2 and "RENDBEN " + IDS[1] in r.stdout, r.stdout)
check("nez nem szal", r.stdout.count("NEM SZAL") == 2, r.stdout)
no_token("nez", r, log)

# 2. default: archived and short threads are set to live and a week; a fine thread and a non-thread are not patched
fx2 = dict(fx, **{"PATCH " + IDS[0]: OK, "PATCH " + IDS[2]: OK})
r, log = run(fx2)
patches = [e for e in log if e.get("call", "").startswith("PATCH")]
check("200 patch-ek", sorted(p["call"].split()[1] for p in patches) == sorted([IDS[0], IDS[2]]), patches)
check("200 torzs", all(p["body"] == {"archived": False, "auto_archive_duration": 10080} for p in patches), patches)
check("200 kilepes", r.returncode == 0, (r.returncode, r.stdout))
check("200 beallitva", r.stdout.count("BEALLITVA") == 2, r.stdout)
no_token("200", r, log)

# 3. the 403 with 50001 on a public thread: named as the missing permission, nothing tried after it, exit 3; 50013 the same
for code in (50001, 50013):
    fx3 = dict(fx, **{"PATCH " + IDS[0]: [[403, {"code": code, "message": f"tok {TOKEN}"}]], "PATCH " + IDS[2]: OK})
    r, log = run(fx3, [IDS[0], IDS[2]])
    calls = [e["call"] for e in log if "call" in e]
    check(f"403/{code} kilepes", r.returncode == 3, (r.returncode, r.stdout))
    check(f"403/{code} sor", f"JOG HIANYZIK {IDS[0]}: 403, Discord-kod {code}" in r.stdout and "Manage Threads" in r.stdout, r.stdout)
    check(f"403/{code} nem probal tovabb", calls == ["GET " + IDS[0], "PATCH " + IDS[0]], calls)
    no_token(f"403/{code}", r, log)

# 3b. a 50001 on a PRIVATE thread (type 12) does not stop the public ones; a 50013 on a private one still stops
fx3b = dict(fx, **{"PATCH " + IDS[2]: [[403, {"code": 50001}]], "PATCH " + IDS[0]: OK})
r, log = run(fx3b, [IDS[2], IDS[0]])
check("privat 50001 tovabb", r.returncode == 1 and "JOG HIANYZIK" not in r.stdout and "PRIVAT" in r.stdout and "BEALLITVA " + IDS[0] in r.stdout, (r.returncode, r.stdout))
fx3c = dict(fx, **{"PATCH " + IDS[2]: [[403, {"code": 50013}]], "PATCH " + IDS[0]: OK})
r, log = run(fx3c, [IDS[2], IDS[0]])
check("privat 50013 megall", r.returncode == 3 and "JOG HIANYZIK " + IDS[2] in r.stdout and not any(e.get("call") == "GET " + IDS[0] for e in log), (r.returncode, r.stdout))

# 4. another 403 (not a permission code) is a plain error, the next thread is still tried, exit 1
fx4 = dict(fx, **{"PATCH " + IDS[0]: [[403, {"code": 50024}]], "PATCH " + IDS[2]: OK})
r, log = run(fx4, [IDS[0], IDS[2]])
check("mas 403", r.returncode == 1 and "JOG HIANYZIK" not in r.stdout and "HIBA " + IDS[0] in r.stdout and "BEALLITVA " + IDS[2] in r.stdout, (r.returncode, r.stdout))

# 5. a 429 is waited out for its retry_after, then the call is repeated; a huge retry_after is capped
fx5 = {"GET " + IDS[0]: [[429, {"retry_after": 1.5}], [429, {"retry_after": 9999}]] + THREAD(IDS[0], True, 60),
       "PATCH " + IDS[0]: [[429, {"retry_after": 0.25}]] + OK}
r, log = run(fx5, [IDS[0]])
sleeps = [e["sleep"] for e in log if "sleep" in e]
check("429 varakozas", sleeps == [1.5, 60.0, 0.25], sleeps)
check("429 vegul beallitva", r.returncode == 0 and "BEALLITVA " + IDS[0] in r.stdout, (r.returncode, r.stdout))
check("429 hivasok", [e["call"] for e in log if "call" in e] == ["GET " + IDS[0]] * 3 + ["PATCH " + IDS[0]] * 2, log)

# 6. no token line: exit 2, nothing called; a malformed id: usage, exit 2, nothing called
r, log = run(fx, ["--nez"], env_text="OTHER=1\n")
check("token nelkul", r.returncode == 2 and not log and "DISCORD_BOT_TOKEN" in r.stderr, (r.returncode, r.stderr, log))
r, log = run(fx, ["--nez", "abc"])
check("hibas azonosito", r.returncode == 2 and not log, (r.returncode, log))

if failures:
    print("PIROS:\n  " + "\n  ".join(failures))
    sys.exit(1)
print("szal-eletben: minden allitas zold")
