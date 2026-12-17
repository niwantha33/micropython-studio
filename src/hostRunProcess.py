"""Host-mount execution: stream output and reap the child before COM handoff."""
import os
import subprocess
import sys
import threading


def _watch_control(fd, cancelled):
    # Use OS reads rather than a Python buffered stdin lock held during
    # interpreter shutdown. EOF means the owning extension disappeared.
    try:
        os.read(fd, 1)
    except OSError:
        pass
    cancelled.set()


def _reap(proc):
    if proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(timeout=3)
        except subprocess.TimeoutExpired:
            proc.kill()
    # Do not release the serial reservation while a live child owns COM.
    proc.wait()


def run_host_process(cmd, watch_stdin=False):
    cancelled = threading.Event()
    if watch_stdin:
        threading.Thread(target=_watch_control, args=(sys.stdin.fileno(), cancelled),
                         daemon=True).start()
    if cancelled.is_set():
        return subprocess.CompletedProcess(cmd, 130, "", "")
    # Directly inherit output pipes: partial lines, no-output loops and
    # arbitrarily long runs must not block the control path.
    proc = subprocess.Popen(
        cmd, stdin=subprocess.DEVNULL if watch_stdin else None,
        creationflags=getattr(subprocess, 'CREATE_NEW_PROCESS_GROUP', 0)
        if sys.platform == 'win32' else 0)
    try:
        while proc.poll() is None:
            if cancelled.wait(0.05):
                print("[RUN] Stop requested; releasing Host mount process.", flush=True)
                return subprocess.CompletedProcess(cmd, 130, "", "")
        return subprocess.CompletedProcess(cmd, proc.returncode, "", "")
    except KeyboardInterrupt:
        return subprocess.CompletedProcess(cmd, 130, "", "")
    finally:
        _reap(proc)
