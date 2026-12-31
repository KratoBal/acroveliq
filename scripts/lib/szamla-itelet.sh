# ANSWERS: does the way from P (live) to S (to be released) need a run of the billing UI gate, or does its page already speak for S?
#
# Sourced, never run: by eles-napi-felhozas.sh (the release's gate 7) and szamla-kapu-ejjel.sh (the night run), so the two cannot
# come to different answers. The rule is in the header of szamla_kapu.py. The caller sets HERE (the scripts folder), WORK (its own
# temp folder), REPO, KLON (a clone of REPO, for a list GitHub cuts), and gh() (an authenticated curl of the GitHub API).
#
#   szamla_itelet <P> <S> <file: GitHub's compare P...S> <the gate's page>
#     SZAMLA_ITELET   nem-kell    P..S touches no billing file
#                     ervenyes    it does, and the green page speaks for S
#                     kell        it does, and no green page speaks for S
#                     merhetetlen it cannot be told; the caller must not go on
#     SZAMLA_MIERT    why, in words;  SZAMLA_LAPSZO  the state of the page, in words
#     SZAMLA_CMP, SZAMLA_FAJLOK   at "kell": the compare whose commits need the gate, and the file listing its billing files

szamla() { python3 -B "$HERE/lib/szamla_kapu.py" "$@" 2> "$WORK/szamla-hiba.txt"; }

szamla_itelet() {
  local p=$1 s=$2 cmp=$3 lap=$4 g='' uton
  SZAMLA_ITELET=merhetetlen SZAMLA_MIERT='' SZAMLA_LAPSZO='' SZAMLA_CMP=$cmp SZAMLA_FAJLOK=$WORK/szamla-ps.txt
  szamla fajlok "$cmp" > "$SZAMLA_FAJLOK" || {
    SZAMLA_MIERT="nem tudni, erint-e szamlazast a kiadas (P..S): $(cat "$WORK/szamla-hiba.txt")"
    return
  }
  { read -r g; read -r SZAMLA_LAPSZO; } < <(szamla lap "$lap")
  [ -n "$g" ] && [ -n "$SZAMLA_LAPSZO" ] || { g=-; SZAMLA_LAPSZO="a kapu lapja nem ertekelheto: $(cat "$WORK/szamla-hiba.txt")"; }
  if [ ! -s "$SZAMLA_FAJLOK" ]; then SZAMLA_ITELET=nem-kell SZAMLA_MIERT="a P..S nem erint szamlazasi fajlt"; return; fi
  if [ "$g" = - ]; then SZAMLA_ITELET=kell SZAMLA_MIERT="nincs zold lap"; return; fi
  if [ "$g" != "$s" ]; then
    gh "https://api.github.com/repos/$REPO/compare/$p...$g?per_page=1" > "$WORK/cmp-pg.json"
    gh "https://api.github.com/repos/$REPO/compare/$g...$s?per_page=100" > "$WORK/cmp-gs.json"
    # identical or ahead with nothing behind on both legs: G lies on the way from P to S
    uton=$(python3 -c "import json,sys
def leg(p):
  try: d=json.load(open(p))
  except Exception: return 'olvashatatlan'
  st=str(d.get('status') or d.get('message') or 'olvashatatlan')
  return 'ok' if st in ('identical','ahead') and d.get('behind_by')==0 else st
print('P..G', leg(sys.argv[1])+',', 'G..S', leg(sys.argv[2]))" "$WORK/cmp-pg.json" "$WORK/cmp-gs.json")
    if [ "$uton" != "P..G ok, G..S ok" ]; then
      SZAMLA_ITELET=kell SZAMLA_MIERT="a zold lap commitja ${g:0:12} nincs a P..S uton ($uton)"
      return
    fi
    # a cut list that the clone cannot complete stays cut: the next line then says it cannot be told
    python3 -B "$HERE/lib/compare_teljes.py" "$KLON" "$g" "$s" "$WORK/cmp-gs.json" 2>/dev/null
    szamla fajlok "$WORK/cmp-gs.json" > "$WORK/szamla-gs.txt" || {
      SZAMLA_MIERT="nem tudni, erint-e szamlazast, ami a kapu ota jott (G..S): $(cat "$WORK/szamla-hiba.txt")"
      return
    }
    if [ -s "$WORK/szamla-gs.txt" ]; then
      SZAMLA_ITELET=kell SZAMLA_CMP=$WORK/cmp-gs.json SZAMLA_FAJLOK=$WORK/szamla-gs.txt
      SZAMLA_MIERT="a zold lap commitja ${g:0:12} ota ujabb szamlazasi valtozas jott"
      return
    fi
  fi
  SZAMLA_ITELET=ervenyes SZAMLA_MIERT="a P..S $(wc -l < "$SZAMLA_FAJLOK") szamlazasi fajlt erint, es a zold lap ${s:0:12}-re ervenyes"
}
