"""Private ESP firmware preflight/backup reader; no write or reset command.

Reuse the existing Studio serial transport and its COM ownership protocol.
Only the host receives the probe output; errors contain fixed codes, not
device data or paths. The caller validates the complete identity/snapshot.
"""
import contextlib
import os
import re
import sys


def read_probe(port, kind, code, connection_factory):
    if (not isinstance(port, str) or ".." in port or
            not re.fullmatch(r"(?:COM[1-9][0-9]*|/dev/[A-Za-z0-9_./:-]+)", port, re.I)
            or kind not in ("runtime", "backup") or not isinstance(code, str)
            or not code or len(code) > 16384):
        return "MPS_FW_INVALID", b""
    connection = None
    status, output = "", b""
    # The shared backend can print device exceptions and lock diagnostics.
    # Keep both out of the public diagnostic stream.
    with open(os.devnull, "w", encoding="utf-8") as sink:
        with contextlib.redirect_stdout(sink), contextlib.redirect_stderr(sink):
            try:
                connection = connection_factory(port, baudrate=115200, debug=False)
                connection.connect()
            except Exception:
                status = "MPS_FW_PORT_BUSY"
            try:
                if not status:
                    try:
                        entered = connection.enter_raw_repl(soft_reset=False)
                    except Exception:
                        entered = False
                    if not entered:
                        status = "MPS_FW_RAW_ENTRY"
                    else:
                        try:
                            rc, data, errors = connection._exec_raw_no_exit(
                                code, timeout=165 if kind == "backup" else 15,
                                stream_stdout=False)
                            if rc or errors:
                                status = "MPS_FW_RAW_EXEC"
                            else:
                                output = data
                        finally:
                            connection._exit_raw_repl()
            except Exception:
                status = status or "MPS_FW_RAW_EXEC"
            finally:
                if connection is not None:
                    # Upstream mpremote explicitly clears RTS before DTR on
                    # Windows to avoid an unintended ESP reset on close.
                    try:
                        serial = getattr(connection, "serial", None)
                        if serial is not None and serial.is_open:
                            serial.rts = False
                            serial.dtr = False
                    except Exception:
                        status = "MPS_FW_CLOSE"
                    finally:
                        try:
                            connection.close()
                        except Exception:
                            status = "MPS_FW_CLOSE"
    return status, b"" if status else output


def main():
    if len(sys.argv) != 4:
        print("MPS_FW_INVALID", file=sys.stderr)
        return 1
    try:
        from mps_backend import SerialConnection
    except Exception:
        print("MPS_FW_SETUP", file=sys.stderr)
        return 1
    status, output = read_probe(*sys.argv[1:], SerialConnection)
    if status:
        print(status, file=sys.stderr)
        return 1
    sys.stdout.buffer.write(output)
    sys.stdout.buffer.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main())
