"""Private JSON-line adapter for production backup qualification.

Host mode executes the actual generated MicroPython snippets using a small
CPython compatibility fixture, not a MicroPython VM or hardware emulator.
Physical mode delegates to the existing production daemon Session.
Never prints device bytes or exceptions outside the response pipe.
"""
import argparse
import builtins
import contextlib
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import types

from hardware import Session

BOARDS = {
    "RPI_PICO": "Raspberry Pi Pico with RP2040",
    "RPI_PICO_W": "Raspberry Pi Pico W with RP2040",
    "RPI_PICO2": "Raspberry Pi Pico 2 with RP2350",
    "RPI_PICO2_W": "Raspberry Pi Pico 2 W with RP2350",
    "esp32c3": "ESP32C3 module with ESP32C3",
    "esp32s3": "ESP32S3 module with ESP32S3",
}


class Fixture:
    def __init__(self, root, board):
        self.root = Path(root).resolve()
        self.uid = bytes.fromhex("0123456789abcdef")
        self.machine = types.SimpleNamespace(unique_id=lambda: self.uid)
        self.sys = types.SimpleNamespace(
            # Production backup/restore snippets temporarily clear sys.path
            # to select native hashlib and restore the original list.
            path=["", "/lib"], modules={}, builtin_module_names=(),
            implementation=types.SimpleNamespace(name="micropython", version=(1, 30, 0)))
        self.os = types.SimpleNamespace(
            stat=lambda p: self.resolve(p).stat(),
            ilistdir=lambda p: ((f.name, f.stat().st_mode, 0, f.stat().st_size)
                               for f in self.resolve(p).iterdir()),
            mkdir=lambda p: self.resolve(p).mkdir(),
            remove=lambda p: self.resolve(p).unlink(),
            rmdir=lambda p: self.resolve(p).rmdir(),
            rename=lambda a, b: self.resolve(a).rename(self.resolve(b)),
            uname=lambda: types.SimpleNamespace(machine=BOARDS[board], release="fixture"))
        namespace = dict(vars(builtins))
        namespace["open"] = lambda p, *a, **kw: self.resolve(p).open(*a, **kw)
        namespace["__import__"] = self.import_module
        self.env = {"__builtins__": namespace}
        (self.root / "unrelated.txt").write_bytes(b"synthetic unrelated file")

    def resolve(self, remote):
        if not isinstance(remote, str) or not remote.startswith("/") or "\\" in remote:
            raise ValueError("Invalid fixture path")
        parts = remote[1:].split("/") if remote != "/" else []
        if any(part in ("", ".", "..") for part in parts):
            raise ValueError("Invalid fixture path")
        local = self.root.joinpath(*parts).resolve()
        if not local.is_relative_to(self.root):
            raise ValueError("Fixture escape")
        return local

    def import_module(self, name, globals=None, locals=None, fromlist=(), level=0):
        if name in ("machine", "sys", "os"):
            return getattr(self, name)
        if name in ("binascii", "hashlib", "json"):
            return builtins.__import__(name, globals, locals, fromlist, level)
        raise ImportError("Unsupported fixture import")

    def code(self, source, execution_timeout=None):
        del execution_timeout
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            exec(compile(source, "<generated-mcu-code>", "exec"), self.env)
        return output.getvalue()


def send(value):
    print(json.dumps(value), flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--board", choices=BOARDS, required=True)
    parser.add_argument("--port")
    args = parser.parse_args()
    session = None
    try:
        with tempfile.TemporaryDirectory(prefix="mps-qualify-fixture-") as folder:
            if args.port:
                from serial.tools.list_ports import comports
                port = args.port.upper() if os.name == "nt" else args.port
                matches = [p for p in comports() if p.device == port and
                           p.vid is not None and p.pid is not None]
                if len(matches) != 1:
                    raise RuntimeError("Physical USB serial port required")
                if args.board.startswith("RPI_") and matches[0].vid != 0x2e8a:
                    raise RuntimeError("Pico USB identity mismatch")
                session = Session(port)
                session.event("connected")
                target = session
            else:
                target = Fixture(folder, args.board)
            send({"ready": True})
            for line in sys.stdin:
                request = json.loads(line)
                if request.get("action") == "close":
                    break
                try:
                    code = request["code"]
                    if not isinstance(code, str) or len(code) > 65536:
                        raise ValueError("Invalid generated code")
                    result = target.code(code, execution_timeout=45)
                    send({"id": request["id"], "stdout": result, "stderr": ""})
                except Exception:
                    send({"id": request["id"], "stdout": "", "stderr": "Execution failed"})
            if session:
                session.close()
                session = None
            send({"closed": True})
        return 0
    except Exception:
        send({"error": "Adapter failed"})
        return 1
    finally:
        if session:
            try:
                session.close()
            except Exception:
                pass


if __name__ == "__main__":
    sys.exit(main())
