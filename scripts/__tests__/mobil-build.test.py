#!/usr/bin/env python3
# Guard for scripts/mobil-build.sh (B49, task b49-kiadasi-ut-elokeszites): the developer path starts builds, it does NOT send anything to
# TestFlight. WHAT TURNS THIS RED:
#   - `--auto-submit` coming back (a build then reaches TestFlight with one command, from the developer token);
#   - the iOS build not using the production profile, or the Android build not using production-apk;
#   - an unpinned eas-cli (`@latest`);
#   - the script going on with a stale clone (its head is not origin/main) or with an unknown argument;
#   - the closing lines no longer pointing to the request path for a TestFlight submission.
# The clone and the Expo token are fakes (MOBIL_KLON, MOBIL_TOKEN_FILE); `npx` is a stub that records its arguments.
import os, shutil, subprocess, sys, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HERE, "..", "mobil-build.sh")

fails = 0
def check(name, want, got):
    global fails
    ok = want == got
    fails += 0 if ok else 1
    print("  [%s] %s%s" % ("PASS" if ok else "FAIL", name, "" if ok else " (got %r, want %r)" % (got, want)))

T = tempfile.mkdtemp(prefix="mobil-build-")
try:
    stub = os.path.join(T, "bin"); os.makedirs(stub)
    marker = os.path.join(T, "npx-hivas")
    with open(os.path.join(stub, "npx"), "w") as f:
        f.write("#!/usr/bin/env bash\necho \"$@\" >> %s\nexit 0\n" % marker)
    os.chmod(os.path.join(stub, "npx"), 0o755)
    token = os.path.join(T, "token"); open(token, "w").write("proba-token\n")
    klon = os.path.join(T, "klon"); os.makedirs(os.path.join(klon, "apps", "mobile"))
    g = lambda *a: subprocess.run(["git", "-C", klon, *a], check=True, capture_output=True)
    g("init", "-q"); g("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x")
    g("update-ref", "refs/remotes/origin/main", "HEAD")

    def run(*args, klon_path=klon):
        e = {**os.environ, "PATH": stub + ":" + os.environ["PATH"], "MOBIL_KLON": klon_path, "MOBIL_TOKEN_FILE": token}
        if os.path.exists(marker): os.remove(marker)
        r = subprocess.run(["bash", SCRIPT, *args], capture_output=True, text=True, env=e)
        calls = open(marker).read().splitlines() if os.path.exists(marker) else []
        return r.returncode, r.stdout + r.stderr, calls

    print("iOS: the production profile, NO --auto-submit")
    rc, out, calls = run("ios")
    check("exit 0, one build call", (0, 1), (rc, len(calls)))
    c = calls[0].split() if calls else []
    check("eas-cli is pinned, the call is `build --platform ios --profile production --non-interactive --no-wait`",
          True, "eas-cli@24.8.0" in c and c[c.index("build"):] == ["build", "--platform", "ios", "--profile", "production", "--non-interactive", "--no-wait"])
    check("no --auto-submit anywhere in the call", False, any("auto-submit" in x for x in calls))
    check("the closing lines point to the request path for a TestFlight submission", True,
          "kerelem.mjs ir --tipus build-ios" in out and "NEM kuld be" in out)

    print("Android: production-apk, no submit")
    rc, out, calls = run("android")
    c = calls[0].split() if calls else []
    check("exit 0, `build --platform android --profile production-apk ...`", (0, True),
          (rc, c[c.index("build"):] == ["build", "--platform", "android", "--profile", "production-apk", "--non-interactive", "--no-wait"] if c else False))

    print("both: two calls, none with --auto-submit")
    rc, out, calls = run("mindketto")
    check("two build calls, no auto-submit", (0, 2, False), (rc, len(calls), any("auto-submit" in x for x in calls)))

    print("the guards stay")
    rc, out, calls = run("ios", klon_path=os.path.join(T, "nincs-klon"))
    check("no clone: exit 1, nothing runs", (1, 0), (rc, len(calls)))
    rc, out, calls = run("valami")
    check("an unknown argument: exit 2, nothing runs", (2, 0), (rc, len(calls)))
    g("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "elorebb")
    rc, out, calls = run("ios")
    check("a clone whose head is not origin/main: exit 3, nothing runs", (3, 0, True), (rc, len(calls), "MEGALLOK" in out))

    print("the source")
    forras = open(SCRIPT, encoding="utf-8").read()
    kod = "\n".join(l for l in forras.splitlines() if not l.lstrip().startswith("#"))
    check("no `--auto-submit` in the code lines", False, "--auto-submit" in kod)
    check("no eas-cli@latest in the code lines (a comment may name the history)", False, "eas-cli@latest" in kod)
finally:
    shutil.rmtree(T, ignore_errors=True)

print()
print("all pass" if fails == 0 else "FAILED: %d" % fails)
sys.exit(1 if fails else 0)
