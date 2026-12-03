"""Copy the production frontend into the Python distribution. Run npm build first."""

import shutil
from pathlib import Path

root = Path(__file__).resolve().parent.parent
source = root / "frontend/dist"
target = root / "backend/src/codyautomation/static"
if not (source / "index.html").exists():
    raise SystemExit("先在 frontend/ 运行 npm ci && npm run build")
shutil.rmtree(target, ignore_errors=True)
shutil.copytree(source, target)
print("前端已打包到 Python 服务静态资源目录")
