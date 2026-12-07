"""Update the script hash in the Content-Security-Policy of site/nba.html after editing its inline script."""
import re, hashlib, base64, sys
p = sys.argv[1] if len(sys.argv) > 1 else 'site/nba.html'
h = open(p, encoding='utf-8').read()
blocks = [m.group(1) for m in re.finditer(r'<script>(.*?)</script>', h, re.S)]
assert len(blocks) == 1, len(blocks)
new = "sha256-" + base64.b64encode(hashlib.sha256(blocks[0].encode()).digest()).decode()
h2, n = re.subn(r"script-src 'self' 'sha256-[A-Za-z0-9+/=]*'", "script-src 'self' '" + new + "'", h)
assert n == 1, n
open(p, 'w', encoding='utf-8').write(h2); print(new)
