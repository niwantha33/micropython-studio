# dbg_bridge.py — runs as a child of the VS Code extension.
#
# Opens the debug CDC port, reads framed events from the board, and sends
# commands from the extension. Talks to the extension via stdin/stdout using
# one JSON object per line.
#
# Stdin (extension → bridge):
#   {"op": "continue"}
#   {"op": "step"}
#   {"op": "step_in"}
#   {"op": "step_out"}
#   {"op": "locals"}
#   {"op": "quit"}
#
# Stdout (bridge → extension), one JSON per line:
#   {"evt": "open",   "port": "COM3"}
#   {"evt": "bp_hit", "ip": 8}
#   {"evt": "trace",  "ip": 12, "op": 55}
#   {"evt": "reply",  "text": "..."}
#   {"evt": "error",  "msg": "..."}
#   {"evt": "closed"}

import binascii
import json
import sys
import threading
import time
import os
import tempfile
import re

sys.path.append(os.path.dirname(__file__))
import mpy_parser

fun_map = {}
workspace_dir = ""

try:
    import serial
except ImportError:
    print(json.dumps({"evt": "error", "msg": "pyserial not installed"}), flush=True)
    sys.exit(1)

CMDS = {
    "continue": 0x10,
    "step":     0x11,
    "locals":   0x12,
    "step_in":  0x13,
    "step_out": 0x14,
    "call_stack": 0x17,
    "globals":  0x1A,
    "rta_on":   0x1B,
    "rta_off":  0x1C,
    "clear_all_bp": 0x1D,
    "taskmap": 0x1E,
    "tasks": 0x1F,
    "list_bp": 0x21,
    "pump_info": 0x22,
}


_event_output_lock = threading.Lock()


def say(**kw):
    # Reader and command threads must never interleave JSON bytes on stdout.
    # A partial frame can otherwise break the Node bridge and terminate DAP.
    with _event_output_lock:
        sys.stdout.write(json.dumps(kw) + "\n")
        sys.stdout.flush()


def reader_loop(ser, stop_evt, stream_stats=None, emit=None):
    say = emit if emit is not None else globals()['say']
    buf = bytearray()
    def account(key, count):
        if stream_stats is not None:
            with stream_stats["lock"]:
                stream_stats[key] += count
    while not stop_evt.is_set():
        try:
            data = ser.read(128)
        except Exception as e:
            say(evt="transport_lost", msg=f"read: {e}")
            stop_evt.set()
            return
        if not data:
            continue
        account('received_bytes', len(data))
        buf.extend(data)
        while buf:
            # Resynchronize before parsing, in this same read. A complete
            # handshake/breakpoint behind noise must not wait for more bytes.
            if buf[0] != 0xAA:
                del buf[0]
                account('discarded_bytes', 1)
                continue
            if len(buf) < 3:
                break
            t = buf[1]
            n = buf[2]

            # Robust frame validation
            is_valid = True
            if t == 0x01 and n != 3:
                is_valid = False
            elif t == 0x02 and n not in (2, 6):
                is_valid = False
            elif t in (0x05, 0x06) and n != 8:
                is_valid = False
            elif t == 0x07 and not (15 <= n <= 74):
                # Runtime symbol: 3*u32 identity, UTF-8 name and CRC16-CCITT.
                is_valid = False
            elif t not in (0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07):
                is_valid = False
            elif n > 256: # Avoid huge buffer reads on corrupt length
                is_valid = False

            if not is_valid:
                buf.pop(0)
                account('discarded_bytes', 1)
                continue

            total = 3 + n
            if len(buf) < total:
                break
            payload = bytes(buf[3:total])
            account('frame_bytes', total)
            if t == 0x01 and n == 3:
                ip = payload[0] | (payload[1] << 8)
                say(evt="trace", ip=ip, op=payload[2])
            elif t == 0x02 and n in (2, 6):
                ip = payload[0] | (payload[1] << 8)
                if n == 6:
                    fun = payload[2] | (payload[3] << 8) | (payload[4] << 16) | (payload[5] << 24)
                    say(evt="bp_hit", ip=ip, fun=fun)
                else:
                    # Legacy firmware only identifies the relative bytecode IP.
                    say(evt="bp_hit", ip=ip)
            elif t == 0x03:
                text = payload.decode(errors="replace")
                say(evt="reply", text=text)
                
                # Parse breakpoint registration to map funPtr -> (module, func)
                if text.startswith("bp "):
                    try:
                        import re
                        m = re.search(r"bp\s+(\d+)\s+@\s+([^.]+)\.([^:]+):(\d+)\s+ip=(\d+)\s+fun=(\d+)", text)
                        if m:
                            slot = int(m.group(1))
                            mod_name = m.group(2)
                            func_name = m.group(3)
                            line_num = int(m.group(4))
                            bp_ip = int(m.group(5))
                            fun_address = int(m.group(6))
                            
                            fun_map[fun_address] = {
                                "file_name": f"{mod_name}.py",
                                "func_name": func_name
                            }
                    except Exception:
                        pass
                
                # Parse paused frame info to resolve stepping source lines
                if "frame=" in text:
                    try:
                        import re
                        m = re.search(r"frame=\((\d+),\s*(\d+),\s*(\d+),\s*(\d+)\)", text)
                        if m:
                            state_len = int(m.group(1))
                            depth = int(m.group(2))
                            ip = int(m.group(3))
                            fun_address = int(m.group(4))
                            
                            if fun_address in fun_map:
                                info = fun_map[fun_address]
                                file_path = None
                                if workspace_dir:
                                    for root, dirs, files in os.walk(workspace_dir):
                                        if info["file_name"] in files:
                                            file_path = os.path.join(root, info["file_name"])
                                            break
                                if not file_path:
                                    for root, dirs, files in os.walk(os.getcwd()):
                                        if info["file_name"] in files:
                                            file_path = os.path.join(root, info["file_name"])
                                            break
                                            
                                if file_path and os.path.exists(file_path):
                                    mpy_file = file_path.replace(".py", ".mpy")
                                    if not os.path.exists(mpy_file) or os.path.getmtime(file_path) > os.path.getmtime(mpy_file):
                                        try:
                                            import subprocess
                                            subprocess.run([sys.executable, "-m", "mpy_cross", file_path], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                                        except:
                                            pass
                                            
                                    if os.path.exists(mpy_file):
                                        try:
                                            rc, qstrs, objs = mpy_parser.parse_mpy(mpy_file)
                                            line_map = mpy_parser.build_line_map(rc)
                                            func_code = None
                                            for name, code in line_map.items():
                                                if name.endswith(info["func_name"]):
                                                    func_code = code
                                                    break
                                            if func_code:
                                                line1 = func_code.get_source_line(ip)
                                                say(evt="step_line", file=file_path.replace("\\", "/"), line=line1)
                                        except:
                                            pass
                    except Exception:
                        pass
            elif t == 0x04 and n >= 2:
                ip = payload[0] | (payload[1] << 8)
                msg = payload[2:].decode(errors="replace")
                say(evt="exception", ip=ip, msg=msg)
            elif t == 0x05 and n == 8:
                fun = payload[0] | (payload[1] << 8) | (payload[2] << 16) | (payload[3] << 24)
                ts = payload[4] | (payload[5] << 8) | (payload[6] << 16) | (payload[7] << 24)
                say(evt="rta_entry", fun=fun, ts=ts)
            elif t == 0x06 and n == 8:
                fun = payload[0] | (payload[1] << 8) | (payload[2] << 16) | (payload[3] << 24)
                ts = payload[4] | (payload[5] << 8) | (payload[6] << 16) | (payload[7] << 24)
                say(evt="rta_exit", fun=fun, ts=ts)
            elif t == 0x07:
                # Metadata is optional: ignore damage rather than mislabeling
                # another function after an overwritten ring buffer record.
                expected_crc = int.from_bytes(payload[-2:], "little")
                if binascii.crc_hqx(payload[:-2], 0xFFFF) == expected_crc:
                    fun = int.from_bytes(payload[0:4], "little")
                    bytecode = int.from_bytes(payload[4:8], "little")
                    context = int.from_bytes(payload[8:12], "little")
                    try:
                        name = payload[12:-2].decode("utf-8")
                    except UnicodeError:
                        name = ""
                    if fun and name and name.isprintable():
                        say(evt="rta_native_name", fun=fun, bytecode=bytecode,
                            context=context, name=name)
            else:
                say(evt="raw", type=t, payload=payload.hex())
            del buf[:total]


def encode_command(msg):
    """Existing v5 command serialization, shared by physical and logical bridges."""
    op = msg.get("op")
    code = CMDS.get(op)
    if code is None and op not in ("set_bp", "clear_bp", "poke_local", "poke_global"):
        raise ValueError("unknown debugger command: " + str(op))
    if op == "set_bp":
        mn = msg.get("module", "").encode()
        fn = msg.get("func", "").encode()
        line = int(msg.get("line", 0)) & 0xFFFF
        payload = bytes([len(mn)]) + mn + bytes([len(fn)]) + fn \
                  + bytes([line & 0xFF, (line >> 8) & 0xFF])
        return (bytes([0xAA, 0x15, len(payload)]) + payload)
    elif op == "clear_bp":
        slot = int(msg.get("slot", 0)) & 0xFF
        return (bytes([0xAA, 0x16, 1, slot]))
    elif op == "poke_local":
        slot = int(msg.get("slot", 0)) & 0xFF
        depth = int(msg.get("depth", 0)) & 0xFF
        expr = msg.get("expr", "").encode()
        payload = bytes([slot, depth]) + expr
        return (bytes([0xAA, 0x18, len(payload)]) + payload)
    elif op == "poke_global":
        depth = int(msg.get("depth", 0)) & 0xFF
        name = msg.get("name", "").encode()
        expr = msg.get("expr", "").encode()
        payload = bytes([depth, len(name)]) + name + expr
        return (bytes([0xAA, 0x19, len(payload)]) + payload)
    else:
        return (bytes([0xAA, code, 0x00]))


def claim_debug_port(port):
    """Cooperate with Studio's existing COM owner lock; never steal a lock."""
    if re.fullmatch(r"COM[1-9][0-9]*", port, re.I):
        port = port.upper()
    safe = re.sub(r"[/\\:]", "_", port)
    filename = os.path.join(tempfile.gettempdir(), "mps_lock_" + safe + ".lock")
    owner = f"{os.getpid()}:debugger"
    try:
        fd = os.open(filename, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError:
        raise RuntimeError("Serial port already reserved; close its owner and refresh. Do not remove a live lock.")
    try:
        os.write(fd, owner.encode("ascii"))
    finally:
        os.close(fd)
    return filename, owner


def release_debug_port(claim):
    if claim is None:
        return
    filename, owner = claim
    try:
        with open(filename, encoding="ascii") as handle:
            if handle.read().strip() != owner:
                return
        os.unlink(filename)
    except OSError:
        pass


def write_frame(ser, frame):
    # A short write or timeout is an uncertain command, not a retry request.
    if ser.write(frame) != len(frame):
        raise OSError("incomplete debug frame write")


def main():
    global workspace_dir
    if len(sys.argv) < 2:
        say(evt="error", msg="usage: dbg_bridge.py <PORT> [WORKSPACE_DIR]")
        sys.exit(1)
    port = sys.argv[1]
    if re.fullmatch(r'COM[1-9][0-9]*', port, re.I):
        port = port.upper()
    if len(sys.argv) > 2:
        workspace_dir = sys.argv[2]
    claim = None
    ser = None
    try:
        claim = claim_debug_port(port)
        # Configure line state before open. The device-side pump treats DTR as
        # the explicit "host owns the debug CDC now" signal and does no endpoint
        # I/O until DTR is asserted.
        ser = serial.Serial()
        ser.port = port
        # Native CDC ignores line coding; the separate C3 UART1 requires
        # its physical wire baud. Default remains unchanged for all existing boards.
        baud = int(os.environ.get("MPS_DEBUG_BAUD", "115200"))
        if baud not in (115200, 921600):
            raise ValueError("Unsupported debug baud")
        ser.baudrate = baud
        ser.timeout = 0.1
        ser.write_timeout = 1.0
        ser.dsrdtr = False
        ser.rtscts = False
        ser.dtr = True
        ser.rts = False
        if os.name != "nt":
            ser.exclusive = True
        ser.open()
    except Exception as e:
        if ser is not None:
            try:
                ser.close()
            except Exception:
                pass
        release_debug_port(claim)
        say(evt="error", msg=f"open {port}: {e}")
        sys.exit(1)

    # Give the runtime CDC one scheduling slice to observe DTR and arm its
    # OUT endpoint before the first command frame is sent.
    time.sleep(0.20)
    say(evt="open", port=port)

    stop_evt = threading.Event()
    stream_stats = {"lock": threading.Lock(), "received_bytes": 0,
                    "discarded_bytes": 0, "frame_bytes": 0}
    t = threading.Thread(target=reader_loop, args=(ser, stop_evt, stream_stats), daemon=True)
    t.start()

    try:
        for line in sys.stdin:
            if stop_evt.is_set():
                break
            line = line.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except Exception:
                say(evt="error", msg=f"bad json: {line!r}")
                continue
            op = msg.get("op")
            if op == "quit":
                break
            if op == "stream_stats":
                with stream_stats["lock"]:
                    snapshot = {k: v for k, v in stream_stats.items() if k != "lock"}
                say(evt="stream_stats", **snapshot)
                continue
            code = CMDS.get(op)
            if code is None and op not in ("set_bp", "clear_bp", "poke_local", "poke_global"):
                say(evt="error", msg=f"unknown op: {op}")
                continue
            try:
                write_frame(ser, encode_command(msg))
                say(evt="sent", op=op)
            except Exception as e:
                say(evt="transport_lost", msg=f"write: {e}")
                stop_evt.set()
                break
    finally:
        # Transport cleanup must not execute/resume the user's application.
        # Continue is sent only by an explicit Continue/Step/Stop operation.
        if not stop_evt.is_set():
            for command in (0x1C, 0x1D):
                try:
                    write_frame(ser, bytes([0xAA, command, 0x00]))
                except Exception:
                    stop_evt.set()
                    break
            if not stop_evt.is_set():
                # Writes are bounded; do not call potentially unbounded flush().
                time.sleep(0.20)
        stop_evt.set()
        t.join(timeout=0.3)
        try:
            ser.close()
        except Exception:
            pass
        release_debug_port(claim)
        say(evt="closed")


if __name__ == "__main__":
    main()
