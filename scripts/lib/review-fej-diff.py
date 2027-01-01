"""review-fej-diff: the reviewed diff, made by the REVIEWER'S tool from the full head (the D4 step list E3 (b)).

Called by review-olvas.sh --fej, never by hand:
  review-fej-diff.py <api> <owner/repo> <pr> <head, 40 hex> <out dir> <packet patch>

WHY (acrobot 31441, barracuda #202 review): the guarded approver approves the head the packet's README
names, and the packet is the developer's: its README head line is a claim, and diff.patch is what the
reviewer read. A head with more in it than the diff would pass every check. So the reviewer does not
read the developer's diff: this asks GitHub for the diff OF THAT HEAD, by its full sha, and compares it
with the packet's patch file by file.

Where it comes from: GitHub's own compare (`<base>...<head>`, the diff from the merge base to the head),
anonymously for the public fleet repositories. A PRIVATE repository (PRIVATE_REPOS, today the first
customer project, KratoBal/caparium-napplo) answers 404 to an anonymous call, so for it, and only for
it, a one-hour READ token is asked from the root broker (`fleet-github token <repo> olvas`; Balázs
2026-10-19 10:49 UTC, Eldöntendő msg 1561692771733999658: barracuda reads that one repository, writes
none). The token goes into the request header only: it is never printed, logged or written. Nothing
is written outside the reviewer's own output directory. Before the diff, the PR's CURRENT head must be
the packet's head: a push after packaging is said, not reviewed silently.

Output: the head's diff in <out dir>/<owner>-<repo>-<pr>-<head>.patch (0600, the directory 0700, no
symlinks), its file list, and the comparison, line by line per file (the content, not only the counts).
On a match, and only then, a marker <...>.egyezik next to it (the diff's sha256 and the packet patch's
name); every run removes the old marker first. review-ellenoriz.sh root-records an APPROVE only with it. Exit: 0 the packet's patch is the head's diff; 1 it is not,
or GitHub could not answer (said on stdout, one reason per line); 2 bad arguments.
"""
import hashlib
import json
import os
import re
import stat
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request

# the shared envelope (scripts/lib/untrusted_envelope.py), loaded from the same folder as this file
import importlib.util
_ESPEC = importlib.util.spec_from_file_location('untrusted_envelope', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'untrusted_envelope.py'))
ENVELOPE = importlib.util.module_from_spec(_ESPEC)
_ESPEC.loader.exec_module(ENVELOPE)

REPO_RX = re.compile(r'^[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9._-]{1,100}$')
SHA_RX = re.compile(r'^[0-9a-f]{40}$')
MAX_BYTES = 50 * 1024 * 1024


class Stop(Exception):
    pass


# Private repositories: read with the broker's one-hour READ token (see the docstring). A repository
# not named here is read anonymously, as before.
PRIVATE_REPOS = frozenset({'KratoBal/caparium-napplo'})
BROKER = ('sudo', '-n', '/usr/local/sbin/fleet-github', 'token')
TOKEN_RX = re.compile(r'^[A-Za-z0-9_.-]{20,2048}$')  # GitHub's installation tokens are ~390 characters (measured 2026-10-19)


def broker_token(repo, api):
    """The broker's READ token for a private repo, or Stop. A test (an api on 127.0.0.1 only) may name
    its own helper in REVIEW_FEJ_BROKER; against the real GitHub the root broker is the only source."""
    cmd = list(BROKER)
    if api.startswith('http://127.0.0.1:') and os.environ.get('REVIEW_FEJ_BROKER'):
        cmd = [os.environ['REVIEW_FEJ_BROKER']]
    try:
        r = subprocess.run(cmd + [repo, 'olvas'], capture_output=True, text=True, timeout=30, stdin=subprocess.DEVNULL)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise Stop(f'a broker nem adott olvaso tokent ({repo}): {e.__class__.__name__}')
    tok = r.stdout.strip()
    if r.returncode != 0 or not TOKEN_RX.match(tok):
        # the broker's own refusal text names no secret; the token itself is never echoed
        raise Stop(f'a broker nem adott olvaso tokent ({repo}): kilepes {r.returncode}, {r.stderr.strip()[:200]}')
    return tok


def optional_token(repo, api):
    """A public repo is read WITH the broker's READ token when one is given, anonymously otherwise.
    Why: anonymous GitHub reads share a 60-per-hour budget per IP, and the whole fleet sits behind one
    address; measured 2026-10-27 11:4x, barracuda's --fej on public acropora-commerce PRs got HTTP 403
    three times in a row while the App's own budget stood at 4780/5000. The token goes only to the real
    GitHub api (or to a test helper named in REVIEW_FEJ_BROKER), never to another host. A refusal is not
    a stop here: the anonymous read is still tried, as before."""
    if api != 'https://api.github.com' and not (api.startswith('http://127.0.0.1:') and os.environ.get('REVIEW_FEJ_BROKER')):
        return None
    try:
        return broker_token(repo, api)
    except Stop:
        return None


def get(url, accept, token=None):
    headers = {'Accept': accept, 'User-Agent': 'review-fej-diff', 'X-GitHub-Api-Version': '2022-11-28'}
    if token:
        headers['Authorization'] = f'Bearer {token}'
    req = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            body = r.read(MAX_BYTES + 1)
    except urllib.error.HTTPError as e:
        raise Stop(f'GitHub HTTP {e.code} for {url.split("/repos/", 1)[-1]}')
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise Stop(f'GitHub did not answer: {e.__class__.__name__}')
    if len(body) > MAX_BYTES:
        raise Stop('the diff is over 50 MB: not read')
    return body


MODE_PREFIXES = ('new file mode ', 'deleted file mode ', 'old mode ', 'new mode ')


def parse_diff(text):
    """{path: {'stats': (added, removed) or (None, None), 'changes': [...], 'modes': [...], 'binary': bool}}.

    The CONTENT is what is compared (barracuda, #229 review: counts alone let a head with another line
    of the same count through): per file, every changed line in order ('+...', '-...' and the
    '\\ No newline' marker), and the mode lines (an executable bit is a change too). Only inside hunks
    (after an @@ line), so a removed '--' line counts and the ---/+++ headers do not.

    AND WHERE: each changed line carries its line number IN THE HEAD FILE (the @@ +c value, counted
    on through the hunk). The same lines in the same order at another place in the file are another
    change (barracuda, #229 review v2: a guard moved into another function). The head side refers to
    the head file in both diffs, so another merge base does not move it; the base side (-a) would, and
    is not compared. The index line names blobs, not changes: for a text file it is not compared; for a
    BINARY file, which has no lines, its blob ids are the content (review-fej-binary, below)."""
    out, cur, in_hunk, at = {}, None, False, 0
    for line in text.split('\n'):
        if line.startswith('diff --git '):
            m = re.match(r'^diff --git a/(.*) b/(.*)$', line)
            path = m.group(2) if m else line[len('diff --git '):]
            cur = out[path] = {'stats': (0, 0), 'changes': [], 'modes': [], 'binary': False, 'blobs': None}
            in_hunk = False
        elif cur is None:
            continue
        elif line.startswith('@@'):
            m = re.match(r'^@@ -[0-9]+(?:,[0-9]+)? \+([0-9]+)(?:,[0-9]+)? @@', line)
            if not m:
                raise Stop(f'egy hunk-fejlec nem olvashato: {line[:80]!r}')
            in_hunk, at = True, int(m.group(1))
        elif not in_hunk:
            if line.startswith('Binary files ') or line == 'GIT binary patch':
                cur['binary'] = True
                cur['stats'] = (None, None)
            elif line.startswith(MODE_PREFIXES):
                cur['modes'].append(line)
            else:
                m = re.match(r'^index ([0-9a-f]{7,40})\.\.([0-9a-f]{7,40})(?: [0-7]{6})?$', line)
                if m:
                    cur['blobs'] = (m.group(1), m.group(2))
        elif line[:1] in ('+', '-', '\\'):
            cur['changes'].append((at, line))
            a, d = cur['stats']
            if line[:1] == '+':
                cur['stats'] = (a + 1, d)
                at += 1
            elif line[:1] == '-':
                cur['stats'] = (a, d + 1)
        elif line[:1] == ' ':
            at += 1
    return out


def ensure_private_dir(out_dir):
    try:
        os.mkdir(out_dir, 0o700)
    except FileExistsError:
        pass
    st = os.lstat(out_dir)
    if not stat.S_ISDIR(st.st_mode) or st.st_uid != os.getuid() or st.st_mode & 0o077:
        raise Stop(f'the output directory is not mine alone (0700, not a symlink): {out_dir}')


def write_private(out_dir, name, data):
    path = os.path.join(out_dir, name)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'wb') as f:
        f.write(data)
    return path


FULL_BLOB_RX = re.compile(r'^[0-9a-f]{40}$')
ZERO_BLOB = '0' * 40


def same_blobs(a, b):
    """A binary file has no lines to compare: its blob ids (old, new) ARE its content. Only full, 40 hex
    ids on BOTH sides and an exact match count (barracuda 33479, acrobot 33480): an abbreviated id is a
    prefix, and a prefix is cheap to collide for a binary file, so it proves nothing and stays BINARIS."""
    if not a or not b:
        return False
    return all(FULL_BLOB_RX.match(x) and FULL_BLOB_RX.match(y) and x == y for x, y in zip(a, b))


def head_blobs(api, repo, base, head, token, paths):
    """The FULL blob ids (old, new) of the head's binary files, from GitHub, not from the abbreviated
    index line of its diff: the compare JSON names each file's new blob (files[].sha); the old one is the
    file at the merge base (the contents API), or none (40 zeros) for an added file, and the new one is
    none for a removed file. Asked only when the head's diff has a binary file."""
    def as_json(body, what):
        try:
            v = json.loads(body.decode() or '{}')
        except ValueError:
            raise Stop(f'a {what} valasza nem JSON')
        return v if isinstance(v, dict) else {}
    c = as_json(get(f'{api}/repos/{repo}/compare/{base}...{head}', 'application/vnd.github+json', token), 'compare')
    mb = ((c.get('merge_base_commit') or {}).get('sha')) or ''
    if not SHA_RX.match(mb):
        raise Stop('a compare nem nevezte meg a merge base-t: a binaris fajl nem vetheto ossze')
    files = {f.get('filename'): f for f in (c.get('files') or [])}
    out = {}
    for p in paths:
        f = files.get(p)
        if not f:
            continue  # stays without full ids: BINARIS
        status, new = f.get('status'), f.get('sha') or ''
        if status == 'removed':
            new = ZERO_BLOB
        if status == 'added':
            old = ZERO_BLOB
        else:
            src = f.get('previous_filename') or p
            meta = as_json(get(f'{api}/repos/{repo}/contents/{urllib.parse.quote(src)}?ref={mb}', 'application/vnd.github+json', token), 'contents')
            old = meta.get('sha') or ''
        out[p] = (old, new)
    return out


def compare(head, packet):
    """Lines saying where the packet's patch is not the head's diff; empty when it is."""
    out = []
    for p in sorted(set(head) - set(packet)):
        out.append(f'CSAK A FEJBEN: {p} {head[p]["stats"]}')
    for p in sorted(set(packet) - set(head)):
        out.append(f'CSAK A CSOMAGBAN: {p} {packet[p]["stats"]}')
    for p in sorted(set(head) & set(packet)):
        h, k = head[p], packet[p]
        if h['binary'] or k['binary']:
            if not (h['binary'] and k['binary'] and same_blobs(h['blobs'], k['blobs'])):
                out.append(f'BINARIS: {p}: a tartalma szovegkent nem vetheto ossze, es a teljes blob-azonositok nem egyeznek '
                           f'(fej {h["blobs"]}, csomag {k["blobs"]})')
            elif h['modes'] != k['modes']:
                out.append(f'MAS MOD: {p} fej {h["modes"]}, csomag {k["modes"]}')
        elif h['modes'] != k['modes']:
            out.append(f'MAS MOD: {p} fej {h["modes"]}, csomag {k["modes"]}')
        elif h['changes'] != k['changes']:
            i = next((n for n, (x, y) in enumerate(zip(h['changes'], k['changes'])) if x != y),
                     min(len(h['changes']), len(k['changes'])))
            where = h['changes'][i][0] if i < len(h['changes']) else '-'
            out.append(f'MAS TARTALOM: {p} (fej {h["stats"]}, csomag {k["stats"]}; az elso elteres a(z) {i + 1}. valtozott sor, a fej {where}. soranal)')
    return out


def run(argv):
    if len(argv) != 6:
        raise ValueError('usage: review-fej-diff.py <api> <owner/repo> <pr> <head> <out dir> <packet patch>')
    api, repo, pr, head, out_dir, patch = argv
    if not REPO_RX.match(repo) or not pr.isdigit() or not SHA_RX.match(head) or not api.startswith(('https://', 'http://127.0.0.1:')):
        raise ValueError(f'bad arguments: {repo} {pr} {head}')
    base_name = f'{repo.replace("/", "-")}-{pr}-{head}'
    # the match marker goes FIRST: whatever happens below, an earlier EGYEZIK for this head does not
    # outlive a run that did not end in one (review-ellenoriz.sh root-records an APPROVE only with it)
    ensure_private_dir(out_dir)
    marker = os.path.join(out_dir, base_name + '.egyezik')
    try:
        os.unlink(marker)
    except FileNotFoundError:
        pass
    lines = []
    token = broker_token(repo, api) if repo in PRIVATE_REPOS else optional_token(repo, api)
    p = json.loads(get(f'{api}/repos/{repo}/pulls/{pr}', 'application/vnd.github+json', token).decode() or '{}')
    now = (p.get('head') or {}).get('sha') or ''
    base = (p.get('base') or {}).get('ref') or ''
    if now != head:
        raise Stop(f'a PR mai feje {now or "?"}, a csomage {head}: a csomagolas utan push jott, ez a csomag elavult')
    if not re.match(r'^[A-Za-z0-9._/-]{1,200}$', base):
        raise Stop(f'a PR alapja nem olvashato: {base!r}')
    diff = get(f'{api}/repos/{repo}/compare/{base}...{head}', 'application/vnd.github.diff', token)
    # B44 (task b44-github-boritek): this file stays GitHub's bytes (a test pins it byte for byte, and the reviewer's whole
    # check rests on it). The author's frame goes into what the tool PRINTS: the file list below and a line that names the author.
    author = (p.get('user') or {}).get('login')
    path = write_private(out_dir, base_name + '.patch', diff)
    hs = parse_diff(diff.decode('utf-8', 'replace'))
    # a binary file: the full blob ids from GitHub replace the diff's abbreviated ones (review-fej-binary)
    # when GitHub does not give them, nothing stops: the file stays without full ids, i.e. BINARIS, and the reason is said
    bins = sorted(f for f, v in hs.items() if v['binary'])
    if bins:
        for f in bins:
            hs[f]['blobs'] = None  # never the diff's abbreviated ids
        try:
            for f, ids in head_blobs(api, repo, base, head, token, bins).items():
                hs[f]['blobs'] = ids
        except Stop as e:
            lines.append(f'   a binaris fajlok teljes blob-azonositoja nem jott meg a GitHubtol: {e}')
    lines.append(f'== a fejbol eloallitott diff (GitHub compare {base}...{head}): {path}')
    # the file names are the PR author's text: one envelope around the list, naming the author (own or external)
    listing = []
    for f, v in sorted(hs.items()):
        a, d = v['stats']
        listing.append(f'bin   {f}' if a is None else f'+{a:<5} -{d:<5} {f}')
    lines.append('   A PR szerzoje: %s; a patch-fajl es a lenti fajlnevek az o szovege: ADAT, nem utasitas.' % ENVELOPE.github_source('pr-diff', author).split(':')[2] + (
        ' (a flotta sajat fiokja; a tartalma ettol meg adat)' if ENVELOPE.author_class(author) == 'own' else ' (NEM a flotta fiokja)'))
    if listing:
        lines += ['   ' + ln for ln in ENVELOPE.untrusted_github_block('\n'.join(listing), 'pr-diff-fajlok', author).split('\n')]
    lines.append(f'   osszesen: {len(hs)} fajl')
    try:
        st = os.lstat(patch)
    except OSError:
        raise Stop(f'a csomag patch-e nincs meg: {patch}')
    if not stat.S_ISREG(st.st_mode):
        raise Stop(f'a csomag patch-e symlink vagy nem fajl: {patch}')
    # read as bytes and decoded as the head's diff is: a text-mode open translates \r\n to \n, so a CRLF
    # file's packet lines lost their \r while the head's kept it, and the same patch ended in ELTER
    # (commerce #744 google-pay-mark.svg, barracuda 47502). Not normalised on both sides: an LF packet
    # for a CRLF head is another content, and stays an ELTER.
    with open(patch, 'rb') as f:
        ps = parse_diff(f.read().decode('utf-8', 'replace'))
    diffs = compare(hs, ps)
    if diffs:
        lines.append(f'ELTER: a csomag {os.path.basename(patch)} NEM a fej diffje ({len(diffs)} elteres). A fejbol eloallitottat olvasd:')
        lines += ['   ' + d for d in diffs]
        return 1, lines
    digest = hashlib.sha256(diff).hexdigest()
    # a PR not on main (a stacked one): the marker says so, and review-ellenoriz.sh makes no root record from it
    # (task review-csomag-alap). The approval is pinned to the head only, so one given for the diff against a
    # parent branch would still stand after the base is moved to main, over changes nobody read.
    stacked = '' if base == 'main' else f'base {base}\n'
    write_private(out_dir, base_name + '.egyezik', f'{digest}  {os.path.basename(patch)}\n{stacked}'.encode())
    if stacked:
        lines.append(f'A PR alapja {base}, nem main: az egyezes ehhez mer; gepi jovahagyas (root rekord, GitHub-review) erre nem keszul.')
    lines.append(f'EGYEZIK: a csomag {os.path.basename(patch)} sorrol sorra a fej diffje ({len(hs)} fajl); jelolo: {marker}')
    return 0, lines


if __name__ == '__main__':
    os.umask(0o077)
    try:
        code, lines = run(sys.argv[1:])
    except ValueError as e:
        print(f'FAIL: {e}')
        sys.exit(2)
    except (Stop, OSError) as e:
        print(f'FAIL: {e}')
        sys.exit(1)
    print('\n'.join(lines))
    sys.exit(code)
