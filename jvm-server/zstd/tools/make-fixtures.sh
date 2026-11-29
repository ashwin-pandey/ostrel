#!/usr/bin/env bash
# Regenerates src/test/resources/fixtures/more with the reference zstd tool. Data is generated text only.
set -euo pipefail
cd "$(dirname "$0")/../src/test/resources/fixtures/more"
rm -f ./*
python3 -I - <<'PY'
import random, json
r = random.Random(11)
words = ["alpha","beta","gamma","delta","epsilon","zeta","eta","theta","iota","kappa","lambda","mu"]
items = [{"id": i, "name": " ".join(r.choice(words) for _ in range(r.randint(1, 5))), "tags": [r.choice(words) for _ in range(3)], "score": r.random()} for i in range(1500)]
open("json.raw", "w").write(json.dumps(items))
mixed = bytearray()
for i in range(1200):
    mixed += ("row %d %s\n" % (i, r.choice(words) * r.randint(1, 6))).encode()
    mixed += bytes(r.getrandbits(8) for _ in range(r.randint(0, 24)))
open("mixed.raw", "wb").write(bytes(mixed))
# 400 KB with long-range repeats: several 128 KB blocks, repeat offsets
chunk = json.dumps(items[:300]).encode()
open("big.raw", "wb").write((chunk + bytes(r.getrandbits(8) for _ in range(900))) * 4 + chunk)
PY
for f in json mixed big; do
  for l in 1 3 19; do zstd -q -$l -f $f.raw -o $f-l$l.zst; done
  cat $f.raw | zstd -q -3 -o $f-nosize.zst            # frame without a content size
  zstd -q -3 --no-check -f $f.raw -o $f-nocheck.zst
done
python3 -I - <<'PY'
d = open("../small.zst", "rb").read()
skip = bytes.fromhex("502a4d18") + (5).to_bytes(4, "little") + b"12345"
open("skippable-first.zst", "wb").write(skip + d)
# magic, descriptor (not single segment), window descriptor for a 128 MiB window, one empty last raw block
open("long27.zst", "wb").write(bytes.fromhex("28b52ffd00880100" + "00"))
# set Dictionary_ID_flag=1 and insert a one-byte dictionary id: a frame that needs a dictionary
desc = d[4] | 1
open("needs-dict.zst", "wb").write(d[:4] + bytes([desc]) + d[5:5 + 0] + b"\x07" + d[5:])
PY
