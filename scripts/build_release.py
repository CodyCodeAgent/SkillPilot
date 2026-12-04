"""Assemble an online installer release after building the frontend and wheel."""

from __future__ import annotations

import argparse
import shutil
import tarfile
import tempfile
from pathlib import Path

root = Path(__file__).resolve().parent.parent
parser = argparse.ArgumentParser()
parser.add_argument("--extra-wheel", type=Path, action="append", default=[])
args = parser.parse_args()
packages = sorted((root / "dist").glob("codyautomation-*.whl"))
if len(packages) != 1:
    raise SystemExit("请先构建当前版本的唯一应用 wheel")
name = "codyautomation-0.1.0-linux-py312"
output = root / "dist" / f"{name}.tar.gz"
with tempfile.TemporaryDirectory() as directory:
    target = Path(directory) / name
    (target / "wheels").mkdir(parents=True)
    for wheel in [packages[0], *args.extra_wheel]:
        if wheel.suffix != ".whl" or not wheel.is_file():
            raise SystemExit("附加 wheel 路径无效")
        shutil.copy2(wheel, target / "wheels" / wheel.name)
    for file in ("README.md", "DESIGN.md", "VALIDATION.md", "constraints.txt", "LICENSE", "NOTICE"):
        shutil.copy2(root / file, target / file)
    shutil.copytree(root / "docs", target / "docs")
    shutil.copytree(root / "LICENSES", target / "LICENSES")
    shutil.copy2(root / "scripts/install.sh", target / "install.sh")
    (target / "install.sh").chmod(0o755)
    with tarfile.open(output, "w:gz") as archive:
        archive.add(target, arcname=name)
print(output)
