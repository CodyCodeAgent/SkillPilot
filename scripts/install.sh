#!/usr/bin/env bash
# Run from an extracted release. All Python packages stay in a dedicated venv.
set -euo pipefail
release_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
if [[ ! -d "$release_dir/wheels" ]]; then
  printf '%s\n' '请使用发行包中的 install.sh；源码安装步骤见 README.md。' >&2
  exit 1
fi
python_bin="${CODY_PYTHON:-python3.12}"
"$python_bin" -c 'import sys; assert sys.platform == "linux" and sys.version_info[:2] == (3, 12), "首版安装器要求 Linux / Python 3.12"'
install_dir="${CODY_INSTALL_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/codyautomation-app}"
if [[ -e "$install_dir" && ! -f "$install_dir/.codyautomation-install" ]]; then
  printf '%s\n' '安装目录已存在且不是本项目安装目录，请设置 CODY_INSTALL_DIR。' >&2
  exit 1
fi
mkdir -p -- "$install_dir"
touch -- "$install_dir/.codyautomation-install"
if [[ ! -x "$install_dir/venv/bin/python" ]]; then
  "$python_bin" -m venv "$install_dir/venv"
fi
shopt -s nullglob
packages=("$release_dir"/wheels/codyautomation-*.whl)
if [[ ${#packages[@]} -ne 1 ]]; then
  printf '%s\n' '发行包应包含一个 CodyAutomation wheel。' >&2
  exit 1
fi
package_spec="${packages[0]}"
if [[ "${CODY_INSTALL_SDK:-0}" == "1" ]]; then
  package_spec="${packages[0]}[ai]"
fi
"$install_dir/venv/bin/python" -m pip install --find-links "$release_dir/wheels" -c "$release_dir/constraints.txt" "$package_spec"
"$install_dir/venv/bin/codyautomation" init
printf '\n安装完成，启动命令：\n%s\n' "$install_dir/venv/bin/codyautomation serve"
