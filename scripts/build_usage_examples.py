"""Build the active Reader's optional sense and example index from our local Kaikki extract."""
import gzip
import json
import re
from pathlib import Path
from build_static_dict import SIMPLE_POS_MAP, extract_scored_senses

root = Path(__file__).resolve().parents[1]
dictionary = root / "public/dict"
lemmas = json.loads((dictionary / "lemmas.json").read_text(encoding="utf8"))
corrections = json.loads((root / "data/dict_corrections.json").read_text(encoding="utf8"))
protected = set(corrections["heteronyms"]) | set(corrections["first"])
active = set()
for shard in (root / "public/wiki-reader").glob("[0-9][0-9][0-9][0-9].json"):
    for article in json.loads(shard.read_text(encoding="utf8")):
        for variant in article["levelVariants"].values():
            for page in variant["pages"]:
                active.update(re.findall("[a-z]{3,}", page["text"].lower()))
active.update(lemmas.get(word, word) for word in list(active))

usage = {}
with gzip.open(root / ".cache/dict-build/simple-extract.jsonl.gz", "rt", encoding="utf8") as source:
    for line in source:
        entry = json.loads(line)
        word = entry.get("word")
        pos = SIMPLE_POS_MAP.get(entry.get("pos"))
        if word not in active or word in protected or pos not in {"noun", "verb", "adj", "adv"}:
            continue
        for sense in entry.get("senses", []):
            rows, _, _ = extract_scored_senses(word, pos, [sense], {}, 145, from_simple=True, collect_lemmas=False)
            if not rows or rows[0]["obsolete"] or rows[0]["niche"]:
                continue
            definition = rows[0]["d"]
            if definition.lower().endswith(" " + word + "."):
                continue  # Do not define a headword by repeating it as the answer.
            example = next((ex["text"] for ex in sense.get("examples", []) if ex.get("text")
                            and not ex.get("ref") and 12 <= len(ex["text"]) <= 110
                            and re.fullmatch(r"[A-Z][^<>|\[\]{}\n]*[.!?]", ex["text"])), None)
            if not example or not definition.endswith(".") or len(definition) < 15 or re.search(r"\bsee\s+[a-z]+,\s*[a-z]+", definition, re.I):
                continue
            notes = usage.setdefault(word, [])
            if sum(n[0] == pos for n in notes) < 2:
                notes.append([pos, definition, example])

assert usage and all(word in active for word in usage)
out = dictionary / "usage-examples.json"
out.write_text(json.dumps(usage, sort_keys=True, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf8")
print(len(usage), "headwords,", sum(map(len, usage.values())), "sense examples,", out.stat().st_size, "bytes")
