#!/usr/bin/env python3
"""A mobil-ota.sh segedje (2026-12-17, acrobot 76243): ket ellenorzes, amit a shell nem tud tisztan.

  runtime-check.py telepites <apps/mobile>
      Egyezik-e a node_modules a package-lock.json-nal. A mert hiba: a kiado klon node_modules-a 2026-10-06-i (SDK 57) volt,
      a lockfile SDK 58, es az `eas update` a helyi node_modules-bol szamolta a runtime-ot (iOS 56e821bc a build c46f20c7-je
      helyett) ES abbol is csomagolt. Kimenet: OK, vagy ELTER es az elso eltero csomagok. Kilepes 0 (egyezik) / 1 (elter).

  runtime-check.py build <platform> <build-list.json>
      A legutolso production build runtime-ja az `eas build:list --json` kimenetebol (a `runtimeVersion` vagy a `runtime.version` mezo).

  runtime-check.py update <platform> <update.json>
      A kiadott frissites runtime-ja az `eas update --json` kimenetebol (a csoportok `platform` es `runtimeVersion` mezoi).
"""
import json
import sys


def telepites(mobile):
    lock = json.load(open(f"{mobile}/package-lock.json"))["packages"]
    try:
        hidden = json.load(open(f"{mobile}/node_modules/.package-lock.json"))["packages"]
    except FileNotFoundError:
        print("ELTER: nincs node_modules/.package-lock.json (nincs telepites)")
        return 1
    elter = []
    for key, meta in lock.items():
        if not key.startswith("node_modules/"):
            continue
        got = hidden.get(key)
        if got is None:
            # egy masik platform opcionalis csomagja (fsevents) vagy egy dev/peer: nem telepul mindenhol
            if meta.get("optional") or meta.get("peer") or meta.get("devOptional"):
                continue
            elter.append(f"{key[13:]} hianyzik (lock {meta.get('version')})")
        elif got.get("version") != meta.get("version"):
            elter.append(f"{key[13:]} {got.get('version')} != lock {meta.get('version')}")
    if elter:
        print(f"ELTER: {len(elter)} csomag, pl. " + "; ".join(elter[:5]))
        return 1
    print("OK")
    return 0


def runtime_of(item):
    if not isinstance(item, dict):
        return None
    if isinstance(item.get("runtimeVersion"), str):
        return item["runtimeVersion"]
    runtime = item.get("runtime")
    if isinstance(runtime, dict) and isinstance(runtime.get("version"), str):
        return runtime["version"]
    return None


def build(platform, path):
    data = json.load(open(path))
    items = data if isinstance(data, list) else [data]
    for item in items:
        if str(item.get("platform", "")).lower() == platform and runtime_of(item):
            print(runtime_of(item))
            return 0
    return 1


def update(platform, path):
    data = json.load(open(path))
    items = data if isinstance(data, list) else data.get("updates", [data]) if isinstance(data, dict) else []
    for item in items:
        if str(item.get("platform", "")).lower() == platform and runtime_of(item):
            print(runtime_of(item))
            return 0
    return 1


if __name__ == "__main__":
    mit = sys.argv[1] if len(sys.argv) > 1 else ""
    if mit == "telepites":
        sys.exit(telepites(sys.argv[2]))
    if mit == "build":
        sys.exit(build(sys.argv[2], sys.argv[3]))
    if mit == "update":
        sys.exit(update(sys.argv[2], sys.argv[3]))
    print(__doc__)
    sys.exit(2)
