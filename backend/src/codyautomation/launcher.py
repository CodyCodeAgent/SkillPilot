"""A small child launcher: parent-death cleanup before consuming a run payload."""

import ctypes
import io
import os
import runpy
import signal
import sys


def main():
    def terminate(_signum, _frame):
        os.killpg(os.getpgrp(), signal.SIGKILL)

    signal.signal(signal.SIGTERM, terminate)
    parent = os.getppid()
    if sys.platform == "linux":
        libc = ctypes.CDLL(None, use_errno=True)
        if libc.prctl(1, signal.SIGTERM, 0, 0, 0) != 0:
            raise RuntimeError("无法建立父进程退出保护")
        if os.getppid() != parent or parent != int(os.environ["CODYAUTOMATION_PARENT_PID"]):
            terminate(None, None)
    payload = sys.stdin.buffer.read(1024 * 1024 + 1)
    if len(payload) > 1024 * 1024:
        raise RuntimeError("输入超过上限")
    sys.stdin = io.StringIO(payload.decode())
    if sys.argv[1] == "--ai":
        runpy.run_module("codyautomation.ai_runner", run_name="__main__")
    elif sys.argv[1] == "--codex":
        runpy.run_module("codyautomation.codex_runner", run_name="__main__")
    elif sys.argv[1] == "--cli":
        runpy.run_module("codyautomation.cli_runner", run_name="__main__")
    else:
        raise RuntimeError("未知 Agent 执行入口")


if __name__ == "__main__":
    main()
