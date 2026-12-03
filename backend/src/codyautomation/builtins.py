import json
from pathlib import Path

from .domain import SkillPublish


async def install(catalog, root: Path | None = None):
    root = root or Path(__file__).parent / "builtin_skills"
    for folder in sorted(root.iterdir()):
        if not folder.is_dir():
            continue
        manifest = json.loads((folder / "skill.json").read_text())
        existing = await catalog.store.read(
            lambda db, name=manifest["name"]: db.execute(
                "SELECT 1 FROM skills WHERE name=?", (name,)
            ).fetchone()
        )
        if existing:
            continue
        files = {
            str(f.relative_to(folder)): f.read_text()
            for f in folder.rglob("*")
            if f.is_file()
            and str(f.relative_to(folder)) not in {"SKILL.md", "skill.json"}
            and not any(part.startswith(".") or part == "__pycache__" for part in f.relative_to(folder).parts)
            and f.suffix not in {".pyc", ".pyo"}
        }
        await catalog.publish(
            SkillPublish(manifest=manifest, instructions=(folder / "SKILL.md").read_text(), files=files)
        )
