"""Windows CI helper: inspect and move only the disposable test app's own top-level windows."""
import argparse
import ctypes
from ctypes import wintypes as w
import json
import os
import sys

def main():
    if sys.platform != "win32" or not (
        os.environ.get("GITHUB_ACTIONS") == "true"
        or os.environ.get("FLUX_DISPOSABLE_WINDOWS") == "1"
    ):
        raise SystemExit("Use an isolated Windows acceptance runner.")
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("pid", type=int)
    p.add_argument("--move", type=int)
    args = p.parse_args()
    if args.pid <= 0:
        raise SystemExit("Missing owned process")
    user = ctypes.WinDLL("user32", use_last_error=True)
    enum = ctypes.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
    user.EnumWindows.argtypes = (enum, w.LPARAM)
    user.EnumWindows.restype = w.BOOL
    user.GetWindowThreadProcessId.argtypes = (w.HWND, ctypes.POINTER(w.DWORD))
    user.GetWindowThreadProcessId.restype = w.DWORD
    user.GetWindowRect.argtypes = (w.HWND, ctypes.POINTER(w.RECT))
    user.GetWindowRect.restype = w.BOOL
    user.IsWindowVisible.argtypes = (w.HWND,)
    user.IsWindowVisible.restype = w.BOOL
    user.GetWindowTextW.argtypes = (w.HWND, w.LPWSTR, ctypes.c_int)
    user.GetWindowTextW.restype = ctypes.c_int
    user.SetWindowPos.argtypes = (w.HWND, w.HWND, ctypes.c_int, ctypes.c_int, ctypes.c_int,
                                  ctypes.c_int, w.UINT)
    user.SetWindowPos.restype = w.BOOL
    windows = []

    def owned(handle):
        pid = w.DWORD()
        return user.GetWindowThreadProcessId(handle, ctypes.byref(pid)) and pid.value == args.pid

    @enum
    def append(handle, _):
        if not owned(handle):
            return True
        rect = w.RECT()
        title = ctypes.create_unicode_buffer(512)
        if not user.GetWindowRect(handle, ctypes.byref(rect)) or not user.GetWindowTextW(handle, title, len(title)):
            return True
        width, height = rect.right-rect.left, rect.bottom-rect.top
        if width >= 180 and height >= 100:
            windows.append(dict(id=handle, title=title.value, visible=bool(user.IsWindowVisible(handle)),
                                x=rect.left, y=rect.top, width=width, height=height))
        return True

    if not user.EnumWindows(append, 0):
        raise ctypes.WinError(ctypes.get_last_error())
    if args.move is not None:
        target = next((row for row in windows if row["id"] == args.move and row["visible"]), None)
        if not target or not owned(args.move):
            raise SystemExit("The visible test window no longer belongs to the spawned application.")
        # SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE. No systemwide mouse or keyboard input.
        if not user.SetWindowPos(args.move, None, target["x"]+17, target["y"]+11, 0, 0, 0x15):
            raise ctypes.WinError(ctypes.get_last_error())
    print(json.dumps(windows, ensure_ascii=True))

if __name__ == "__main__":
    main()
