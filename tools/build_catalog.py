"""Build characters.json from every characters/**/character.json.

Each character lives in its own folder, e.g. characters/my-game/hero/, containing:
  character.json   {"name": "Hero", "game": "My Game", "model": "model.glb", ...}
  model.glb        (or .fbx + its textures)
  thumbnail.webp   (optional)

Usage: python tools/build_catalog.py
"""
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CHARACTERS = ROOT / "characters"
OUTPUT = ROOT / "characters.json"


def build(verbose=True):
    entries, problems = [], []
    for meta_path in sorted(CHARACTERS.rglob("character.json")):
        folder = meta_path.parent
        rel = folder.relative_to(ROOT).as_posix()            # characters/my-game/hero
        char_id = folder.relative_to(CHARACTERS).as_posix()  # my-game/hero
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, UnicodeDecodeError) as err:
            problems.append(f"{rel}/character.json: invalid JSON ({err})")
            continue

        model = meta.get("model") or next(
            (p.name for ext in ("glb", "gltf", "fbx") for p in sorted(folder.glob(f"*.{ext}"))), None)
        if not model or not (folder / model).is_file():
            problems.append(f"{rel}: model file '{model}' not found")
            continue

        thumb = meta.get("thumbnail")
        if thumb and not (folder / thumb).is_file():
            problems.append(f"{rel}: thumbnail '{thumb}' not found (ignored)")
            thumb = None
        if not thumb:
            thumb = next((p.name for p in sorted(folder.glob("thumbnail.*"))), None)

        animations = [a for a in meta.get("animations", []) if (folder / a).is_file()]
        for a in set(meta.get("animations", [])) - set(animations):
            problems.append(f"{rel}: animation file '{a}' not found (ignored)")

        entries.append({
            "id": char_id,
            "name": meta.get("name") or folder.name,
            "game": meta.get("game") or (folder.parent.name if folder.parent != CHARACTERS else "Other"),
            "folder": rel + "/",
            "model": model,
            "thumbnail": f"{rel}/{thumb}" if thumb else None,
            "animations": animations,
            "defaultAnimation": meta.get("defaultAnimation"),
            "notes": meta.get("notes"),
            "size": (folder / model).stat().st_size,
        })

    entries.sort(key=lambda e: (e["game"].lower(), e["name"].lower()))
    OUTPUT.write_text(json.dumps({
        "generated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "characters": entries,
    }, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    if verbose:
        print(f"characters.json: {len(entries)} character(s)")
        for p in problems:
            print("  warning:", p)
    return entries, problems


if __name__ == "__main__":
    _, problems = build()
    sys.exit(0)
