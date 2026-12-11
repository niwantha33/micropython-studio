"""Developer-only physical-board sandbox. No hardware is accessed on import."""
import hashlib
import html
import json
import os
from pathlib import Path
import re
import queue
import threading
import subprocess
import struct
import sys
import tempfile
import time
import uuid

ROOT = Path(__file__).resolve().parents[2]
REPORT = ROOT / "reports" / "qualification" / "sandbox"
BACKEND = ROOT / "src" / "mps_backend.py"
PROFILES = {
    "Pico": ("rp2040", False, "Raspberry Pi Pico"),
    "Pico H": ("rp2040", False, "Raspberry Pi Pico H"),
    "Pico W": ("rp2040", True, "Raspberry Pi Pico W"),
    "Pico WH": ("rp2040", True, "Raspberry Pi Pico WH"),
    "Pico 2": ("rp2350", False, "Raspberry Pi Pico 2"),
    "Pico 2 H": ("rp2350", False, "Raspberry Pi Pico 2 H"),
    "Pico 2 W": ("rp2350", True, "Raspberry Pi Pico 2 W"),
    "Pico 2 WH": ("rp2350", True, "Raspberry Pi Pico 2 WH"),
    "ESP32-S3": ("esp32", True, "esp32s3"),
}
GROUPS = (
    ("core", "USB / shell / Stop / file transfer / GC"),
    ("debug", "Debugger / breakpoints / stepping / scopes / RTA"),
    ("project", "Sandbox project / file create, update, rename, delete"),
    ("package", "MicroPython package download and import"),
    ("wifi", "Wi-Fi scan / connection"),
    ("remote", "WebREPL authentication / run / reconnect / transfer"),
)
# The catalogue is exhaustive, but a backend check is NOT a GUI command test.
# Unmapped commands and all real VS Code UI interactions remain NOT RUN.
COMMAND_GROUPS = {
    "openShell": "core", "stopRun": "core", "runThisScriptOnMcuConsole": "core",
    "openMemoryAnalyzer": "core", "startDebug": "debug",
    "configureDebugAdapter": "debug", "configureNativeDebug": "debug",
    "showDebuggerDetails": "debug", "openLegacyDebugPanel": "debug",
    "createNewProject": "project", "newDeviceFolder": "project",
    "renameDeviceFile": "project", "deleteDeviceFile": "project",
    "deleteDeviceFolder": "project", "uploadFileToDevice": "project",
    "uploadFolderToDevice": "core", "readDeviceFile": "core",
    "downloadFromDevice": "core", "installPackage": "package",
    "openDeviceDashboard": "wifi", "flashFirmware": "flash",
}


def inventory():
    from serial.tools.list_ports import comports
    return [p for p in comports() if p.vid is not None and p.pid is not None]


def selected_port(port, ports):
    matches = [p for p in ports if p.device.casefold() == port.casefold()]
    if len(matches) != 1:
        raise ValueError("Select an enumerated physical USB serial interface")
    return matches[0]


def validate_ports(profile, port, debug_port, ports):
    family, _, _ = PROFILES[profile]
    p = selected_port(port, ports)
    if family.startswith("rp") and p.vid != 0x2e8a:
        raise ValueError("Pico requires Raspberry Pi USB VID")
    if debug_port:
        d = selected_port(debug_port, ports)
        if d.device == p.device:
            raise ValueError("REPL and debug interfaces must be different")
        if not p.serial_number or p.serial_number != d.serial_number or (p.vid, p.pid) != (d.vid, d.pid):
            raise ValueError("Debug interface identity cannot be matched to REPL; not safe to proceed")
    return p.device


def usb_identity(port):
    return (port.vid, port.pid, port.serial_number, port.location)


def validate_identity(profile, text):
    family, wireless, _ = PROFILES[profile]
    ident = text.lower()
    if "micropython" not in ident:
        raise ValueError("Expected MicroPython firmware")
    if family == "esp32":
        if not re.search(r"esp32[-_ ]?s3", ident):
            raise ValueError("Selected board is ESP32-S3 but firmware identifies another chip")
    else:
        if family not in ident:
            raise ValueError("Pico silicon mismatch")
        # H/WH are header variants; they cannot be distinguished in software.
        has_w = bool(re.search(r"pico(?: 2)? wh?\b", ident))
        if "pico" not in ident or has_w != wireless:
            raise ValueError("Pico wireless variant mismatch or unrecognised machine string")


def owned_path(token):
    if not re.fullmatch(r"[0-9a-f]{16}", token):
        raise ValueError("Invalid sandbox token")
    return "/mps_hil_" + token


def cleanup_script(remote):
    if not re.fullmatch(r"/mps_hil_[0-9a-f]{16}", remote):
        raise ValueError("Refusing cleanup outside owned sandbox")
    # Only called after exclusive mkdir succeeds in this run.
    return (
        "import os\n"
        "def _mps_clean(p):\n"
        " for n in os.listdir(p):\n"
        "  assert n not in ('.','..') and '/' not in n and '\\\\' not in n\n"
        "  q=p+'/'+n\n"
        "  if os.stat(q)[0]&0x4000: _mps_clean(q)\n"
        "  else: os.remove(q)\n"
        " os.rmdir(p)\n"
        "_mps_clean(" + repr(remote) + ")"
    )


def run_process(argv, emit, timeout=600):
    # No shell, no secret arguments. Child output may contain board file paths.
    env = dict(os.environ, PYTHONIOENCODING="utf-8", PYTHONUNBUFFERED="1")
    process = subprocess.Popen(argv, cwd=ROOT, stdout=subprocess.PIPE,
                               stderr=subprocess.STDOUT, text=True, encoding="utf-8",
                               errors="replace", env=env)
    pending = queue.Queue()
    def reader():
        try:
            for line in process.stdout:
                pending.put(line)
        finally:
            pending.put(None)
    worker = threading.Thread(target=reader, daemon=True)
    worker.start()
    deadline = None if timeout is None else time.monotonic() + timeout
    tail = []
    try:
        while True:
            if deadline is not None and time.monotonic() >= deadline:
                raise TimeoutError("Child timed out; verify serial ownership before rerunning")
            try:
                line = pending.get(timeout=0.25)
            except queue.Empty:
                continue
            if line is None:
                break
            emit(line.rstrip())
            tail.append(line)
            if len(tail) > 100:
                tail.pop(0)
        remaining = None if deadline is None else max(0.1, deadline - time.monotonic())
        if process.wait(timeout=remaining):
            raise RuntimeError("Child process failed with exit code %d" % process.returncode)
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()
        worker.join(timeout=2)
        process.stdout.close()
    return "".join(tail)


def node_request(op, **fields):
    result = subprocess.run(["node", str(Path(__file__).with_name("sandbox_network.cjs"))],
                            cwd=ROOT, input=json.dumps({"op": op, **fields}),
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                            encoding="utf-8", timeout=45)
    if result.returncode:
        # Never relay potentially credential-bearing transport errors.
        raise RuntimeError("Production network helper failed: " + op)
    return json.loads(result.stdout)


def verify_uploaded_bytes(session, remote_path, expected):
    """Compare file bytes, not REPL terminal line endings or stripped text."""
    raw = session.code("import binascii; print(binascii.hexlify(open(" +
                       repr(remote_path) + ", 'rb').read()).decode())").strip()
    if not re.fullmatch(r"(?:[0-9a-fA-F]{2})*", raw):
        raise RuntimeError("Invalid uploaded file hex evidence")
    actual = bytes.fromhex(raw)
    if actual != expected:
        raise RuntimeError("Uploaded code content mismatch: expected %d bytes SHA256 %s; actual %d bytes SHA256 %s" %
                           (len(expected), hashlib.sha256(expected).hexdigest(),
                            len(actual), hashlib.sha256(actual).hexdigest()))


def generate_project(directory, profile, port, debug_port=""):
    directory.mkdir(parents=True, exist_ok=False)
    main = directory / "main"
    (main / "lib").mkdir(parents=True)
    (directory / ".vscode").mkdir()
    (main / ".mcu").write_text(PROFILES[profile][2], encoding="utf-8")
    (main / "main.py").write_text(
        "def worker(value):\n    return value + 1\n\nprint(worker(41))\n", encoding="utf-8")
    (main / "lib" / "fixture.py").write_text("VALUE = 42\n", encoding="utf-8")
    # Studio's INI reader removes quotes but does not unescape JSON backslashes.
    def quoted(p):
        value = Path(p).as_posix()
        if '"' in value or "\n" in value or "\r" in value:
            raise ValueError("Unsupported project path for device.cfg")
        return '"' + value + '"'
    (directory / "device.cfg").write_text(
        "[device]\nport = " + port + "\nmcu = " + PROFILES[profile][2] +
        "\ndevice_firmware = MicroPython\nsync_folder = device_code\nroot_folder = " +
        directory.name + "\n\n[filePath]\nprojectDir = " + quoted(directory.parent) +
        "\nProjectFolder = " + quoted(directory) + "\ndeviceCodeDir = " + quoted(main) +
        "\nvirtualEnv = " + quoted(sys.prefix) + "\nvirtualPython = " + quoted(sys.executable) +
        "\n", encoding="utf-8")
    if debug_port:
        (directory / ".vscode" / "launch.json").write_text(json.dumps({
            "version": "0.2.0", "configurations": [{
                "type": "micropython-studio", "request": "attach",
                "name": "Hardware sandbox: attach", "replPort": port, "debugPort": debug_port
            }]}, indent=2), encoding="utf-8")
    return main


def command_catalogue():
    package = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
    return [{"command": c["command"], "title": c["title"],
             "related_backend_group": COMMAND_GROUPS.get(c["command"].split(".")[-1]),
             "registration_status": "NOT RUN", "host_command_status": "NOT RUN",
             "ui_status": "NOT RUN"}
            for c in package["contributes"]["commands"]]


def make_flash_args(profile, port, image, expected_sha, offset):
    if profile != "ESP32-S3":
        raise ValueError("Pico UF2 flashing is guided/manual in this harness")
    if not re.fullmatch(r"0x[0-9a-fA-F]+", offset):
        raise ValueError("Explicit firmware offset is required (hex)")
    address = int(offset, 16)
    if address > 0xFFFFFF or address % 4096:
        raise ValueError("Firmware offset must be sector-aligned and within 16 MiB")
    image = Path(image).resolve(strict=True)
    if image.suffix.lower() != ".bin" or not image.is_file():
        raise ValueError("Select the board-specific .bin file")
    if not re.fullmatch(r"[0-9a-fA-F]{64}", expected_sha):
        raise ValueError("Enter the published firmware SHA-256")
    if image.stat().st_size <= 0 or address + image.stat().st_size > 0x1000000:
        raise ValueError("Image exceeds selected 16 MiB address range or is empty")
    with image.open("rb") as stream:
        digest = hashlib.sha256(stream.read()).hexdigest()
    if digest != expected_sha.lower():
        raise ValueError("Firmware SHA-256 mismatch")
    base = [sys.executable, "-m", "esptool", "--chip", "esp32s3", "--port", port]
    return base + ["flash_id"], base + ["write_flash", "-z", "--flash_size", "detect",
                                        offset, str(image)]


def inspect_pico_uf2(profile, image, expected_sha):
    """Conservative single-family executable UF2 preflight, never write a drive."""
    family, _, _ = PROFILES[profile]
    allowed = {"rp2040": 0xe48bff56, "rp2350": 0xe48bff59}
    if family not in allowed:
        raise ValueError("Select a Pico profile")
    image = Path(image).resolve(strict=True)
    if not image.is_file() or image.suffix.lower() != ".uf2":
        raise ValueError("Select a board-specific UF2")
    if not re.fullmatch(r"[0-9a-fA-F]{64}", expected_sha):
        raise ValueError("Enter the independently obtained SHA-256")
    data = image.read_bytes()
    if not data or len(data) % 512 or len(data) > 64 * 1024 * 1024:
        raise ValueError("Invalid UF2 length")
    digest = hashlib.sha256(data).hexdigest()
    if digest != expected_sha.lower():
        raise ValueError("UF2 SHA-256 mismatch")
    count = len(data) // 512
    seen = set()
    for index in range(count):
        block = data[index * 512:(index + 1) * 512]
        magic0, magic1, flags, address, size, number, total, family_id = struct.unpack_from("<8I", block)
        if (magic0, magic1, struct.unpack_from("<I", block, 508)[0]) != (
                0x0A324655, 0x9E5D5157, 0x0AB16F30):
            raise ValueError("Invalid UF2 block magic")
        if not flags & 0x2000 or flags & 0x1001 or family_id != allowed[family]:
            raise ValueError("Unsupported UF2 block or wrong silicon family")
        if size != 256 or address % 256 or not 0x10000000 <= address < 0x11000000:
            raise ValueError("Unsupported UF2 payload or flash address")
        if total != count or number >= count or number in seen:
            raise ValueError("Missing or duplicate UF2 block")
        seen.add(number)
    return {"status": "UF2 PREFLIGHT PASS", "board": profile, "firmware_sha256": digest,
            "blocks": count, "flash_status": "NOT RUN", "post_flash_qualification": "NOT RUN"}


def runtime_identity(session, profile):
    """Return a stable device-ID digest and observed firmware identity."""
    text = session.code("import sys,os; print(sys.implementation.name); print(os.uname())")
    validate_identity(profile, text)
    raw = session.code("import machine,binascii; print(binascii.hexlify(machine.unique_id()).decode())").strip().lower()
    if not re.fullmatch(r"(?:[0-9a-f]{2}){4,64}", raw) or set(raw) <= {"0"}:
        raise ValueError("Device did not return a usable unique identity")
    return {"device_id_sha256": hashlib.sha256(bytes.fromhex(raw)).hexdigest(),
            "firmware_identity": text.strip()}


def flash_receipt_matches(receipt, profile, commit, observed):
    return (receipt.get("status") == "FLASH VERIFIED" and
            receipt.get("board") == profile == "ESP32-S3" and receipt.get("commit") == commit and
            receipt.get("write_verified") is True and
            re.fullmatch(r"[0-9a-f]{64}", receipt.get("firmware_sha256", "")) is not None and
            re.fullmatch(r"[0-9a-f]{64}", observed.get("device_id_sha256", "")) is not None and
            receipt.get("device_id_sha256") == observed.get("device_id_sha256"))


def flash_esp(profile, port, image, sha, offset, confirmation, emit, *, dedicated=False):
    if confirmation != "FLASH " + port:
        raise ValueError("Explicit flash confirmation does not match selected port")
    if not dedicated:
        raise ValueError("Explicit dedicated-board consent is required")
    if profile != "ESP32-S3":
        raise ValueError("ESP32-S3 only")
    from hardware import Session
    original = selected_port(port, inventory())
    identity = usb_identity(original)
    if not original.serial_number or not original.location:
        raise ValueError("Flash qualification requires stable USB serial and location")
    port = original.device

    def same_interface():
        current = inventory()
        matches = [p for p in current if usb_identity(p) == identity]
        if len(matches) != 1 or matches[0].device != port:
            raise RuntimeError("USB interface changed or became ambiguous during flash")

    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    # Work from a private verified snapshot, not a mutable download path.
    with tempfile.TemporaryDirectory(prefix="mps-flash-") as directory:
        source = Path(image).resolve(strict=True)
        make_flash_args(profile, port, source, sha, offset)
        staged = Path(directory) / "firmware.bin"
        staged.write_bytes(source.read_bytes())
        probe, write = make_flash_args(profile, port, staged, sha, offset)
        same_interface()
        session = Session(port)
        try:
            session.event("connected")
            before = runtime_identity(session, profile)
        finally:
            session.close()
        same_interface()
        run_process(probe, emit, timeout=90)
        same_interface()
        # Validate the same staged image again immediately before writing.
        _, write = make_flash_args(profile, port, staged, sha, offset)
        run_process(write, emit, timeout=None)
        same_interface()
        verify = probe[:-1] + ["verify_flash", "--flash_size", "detect", offset, str(staged)]
        run_process(verify, emit, timeout=600)
        same_interface()
    emit("Write and flash verification completed. Run core qualification on the same board.")
    return {"status": "FLASH VERIFIED", "firmware_sha256": sha.lower(),
            "offset": offset, "board": profile, "port": port, "commit": commit,
            "receipt_id": uuid.uuid4().hex, "write_verified": True,
            "device_id_sha256": before["device_id_sha256"],
            "before_firmware": before["firmware_identity"],
            "flash_status": "VERIFIED — CORE TEST PENDING", "post_flash_qualification": "NOT RUN"}


def host_feature_catalogue():
    registry = json.loads(Path(__file__).with_name("features.json").read_text(encoding="utf-8"))
    return [{"id": f["id"], "name": f["name"], "status": "NOT RUN"} for f in registry["features"]]


def exact_ids(rows, expected, key):
    values = [row.get(key) for row in rows]
    return len(values) == len(expected) and set(values) == set(expected)


def coverage_outcome(report):
    """Missing groups, registry entries, UI commands or firmware evidence block approval."""
    groups = report.get("groups", {})
    commands = report.get("ide_commands", [])
    features = report.get("host_features", [])
    if (report.get("status") == "FAIL" or report.get("host_status") == "FAIL" or
            any(v == "FAIL" for v in groups.values()) or
            any(c.get("ui_status") == "FAIL" for c in commands) or
            report.get("flash_status") == "FAIL" or
            any(f.get("status") == "FAIL" for f in features)):
        return "FAIL"
    profile = report.get("board_profile")
    if profile not in PROFILES:
        return "INCOMPLETE — board profile missing"
    # Only Wi-Fi groups on a non-wireless board are exempt.
    exempt = {"wifi", "remote"} if not PROFILES[profile][1] else set()
    if (report.get("host_status") != "PASS" or
            set(groups) != {g for g, _ in GROUPS} or
            any(v != ("NOT APPLICABLE" if g in exempt else "PASS") for g, v in groups.items()) or
            not exact_ids(commands, [c["command"] for c in command_catalogue()], "command") or
            any(c.get("ui_status") != "PASS" for c in commands) or
            report.get("flash_status") != "PASS" or
            report.get("flash_evidence", {}).get("post_flash_qualification") != "PASS" or
            not exact_ids(features, [f["id"] for f in host_feature_catalogue()], "id") or
            any(f.get("status") != "PASS" for f in features) or
            report.get("working_tree") != "clean"):
        return "INCOMPLETE — coverage gaps remain"
    return "PASS"


def write_html_report(report, output):
    e = lambda value: html.escape(str(value), quote=True)
    rows = "".join("<tr><td>" + e(group) + "</td><td>" + e(status) + "</td></tr>"
                   for group, status in report.get("groups", {}).items())
    checks = "".join("<tr><td>" + e(r["name"]) + "</td><td>" + e(r["status"]) +
                     "</td><td>" + e(r.get("seconds", "")) + "</td><td><pre>" +
                     e(r.get("error", json.dumps(r.get("evidence"), indent=2))) +
                     "</pre></td></tr>" for r in report.get("tests", []))
    features = "".join("<tr><td>" + e(f["id"]) + "</td><td>" + e(f["name"]) +
                       "</td><td>" + e(f["status"]) + "</td></tr>"
                       for f in report.get("host_features", []))
    commands = "".join("<tr><td>" + e(c["title"]) + "</td><td>" +
                       e(c["related_backend_group"] or "Unmapped") + "</td><td>" +
                       e(c.get("registration_status", "NOT RUN")) + "</td><td>" +
                       e(c.get("host_command_status", "NOT RUN")) + "</td><td>" +
                       e(c["ui_status"]) + "</td></tr>" for c in report.get("ide_commands", []))
    output.write_text(
        '<!doctype html><html lang="en"><meta charset="utf-8"><title>Hardware sandbox report</title>'
        '<style>body{font:15px system-ui;margin:32px;color:#172033;background:#f4f7fb}'
        'table{width:100%;border-collapse:collapse;background:white;margin:12px 0 24px}'
        'th,td{border:1px solid #dbe2ea;padding:9px;text-align:left;vertical-align:top}'
        'th{background:#e7edf6}pre{white-space:pre-wrap;overflow-wrap:anywhere;margin:0}'
        'h1,h2{color:#17345a}</style><h1>MicroPython Studio — Hardware sandbox</h1><p><strong>' +
        e(report.get("overall", report["status"])) + '</strong></p><p>Physical result: ' +
        e(report["status"]) + ' | Host qualification: ' + e(report.get("host_status", "NOT RUN")) +
        ' | Flash: ' + e(report.get("flash_status", "NOT RUN")) + '</p><p>Board: ' + e(report.get("board_profile", "")) +
        ' | Commit: ' + e(report.get("commit", "")) + '</p><p>' +
        e(report.get("scope", "")) + '</p><p>' + e(report.get("error", "")) + ' ' +
        e(report.get("cleanup_error", "")) + '</p><h2>Observed runtime identity</h2><pre>' +
        e(json.dumps({"start": report.get("runtime_start"), "end": report.get("runtime_end"),
                      "cycles": report.get("cycles")}, indent=2)) + '</pre><h2>Firmware evidence</h2><pre>' +
        e(json.dumps(report.get("flash_evidence", {}), indent=2)) + '</pre><h2>Selected backend groups</h2>'
        '<table><tr><th>Group</th><th>Result</th></tr>' + rows + '</table><h2>Physical evidence</h2>'
        '<table><tr><th>Check</th><th>Result</th><th>Seconds</th><th>Evidence</th></tr>' +
        checks + '</table><h2>Host feature registry</h2><p>Every registered feature is listed. ' +
        ('<a href="host/index.html">Full host test evidence</a>' if report.get("host_report") else '') +
        '</p><table><tr><th>ID</th><th>Feature</th><th>Host status</th></tr>' + features +
        '</table><h2>IDE command coverage</h2><p>Backend evidence is not a VS Code UI test.</p>'
        '<table><tr><th>Command</th><th>Related group</th><th>Registration</th><th>Host execution</th><th>Physical / visual UI</th></tr>' +
        commands + '</table></html>', encoding="utf-8")


def validate_hardware_evidence(data, report, debug_enabled):
    """A child process exit or empty PASS JSON is not hardware evidence."""
    required = {"HIL-%03d" % i for i in (1, 2, 3, 4, 5, 6, 7, 8, 9, 14)}
    if debug_enabled:
        required.update("HIL-%03d" % i for i in (10, 11, 12, 13, 15, 18, 19))
        if PROFILES[report["board_profile"]][0].startswith("rp"):
            required.add("HIL-020")
    rows = data.get("tests", [])
    if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
        return False
    ids = [str(row.get("name", "")).split(" ", 1)[0] for row in rows]
    return (data.get("status") == "PASS" and data.get("port") == report["port"] and
            data.get("commit") == report["commit"] and data.get("cycles") == report["cycles"] and
            data.get("board") == PROFILES[report["board_profile"]][0] and
            data.get("debug_port") == report["debug_port"] and not data.get("cleanup_error") and
            len(ids) == len(set(ids)) and required.issubset(ids) and
            all(row.get("status") == "PASS" for row in rows))


def run_sandbox(config, emit):
    from hardware import Session
    profile = config["profile"]
    enabled = set(config["groups"])
    if enabled - {key for key, _ in GROUPS}:
        raise ValueError("Unknown test group")
    if "debug" in enabled:
        enabled.add("core")
    if not config.get("dedicated"):
        raise ValueError("Explicit dedicated-board consent is required")
    if "remote" in enabled and "wifi" not in enabled:
        raise ValueError("Remote testing requires Wi-Fi testing")
    if enabled.intersection({"wifi", "remote"}) and not PROFILES[profile][1]:
        raise ValueError("Selected Pico does not have Wi-Fi")
    if "debug" in enabled and not config["debug_port"]:
        raise ValueError("Select a separate debug CDC interface")
    if not enabled:
        raise ValueError("Select at least one test group")
    cycles = int(config["cycles"])
    if not 1 <= cycles <= 100:
        raise ValueError("Cycles must be in range 1..100")
    ports = inventory()
    port = validate_ports(profile, config["port"], config["debug_port"] if "debug" in enabled else "", ports)
    if config.get("enrollment") is not None:
        if config["enrollment"].resolve(ports) != (port, config.get("debug_port", "")):
            raise RuntimeError("Enrolled USB interface changed before test; refusing to open the board")
    identity = usb_identity(selected_port(port, ports))
    token = uuid.uuid4().hex[:16]
    remote = owned_path(token)
    run_dir = REPORT / token
    run_dir.mkdir(parents=True)
    report = {"schema": 2, "run_id": token, "started_ns": time.time_ns(), "cycles": cycles,
              "board_profile": profile, "port": port,
              "debug_port": config["debug_port"] if "debug" in enabled else None,
              "commit": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip(),
              "working_tree": "dirty" if subprocess.check_output(["git", "status", "--porcelain"], cwd=ROOT, text=True).strip() else "clean",
              "scope": "Physical backend tests and isolated VS Code host-command evidence; visual/physical UI not qualified",
              "groups": {key: "NOT RUN" if key in enabled else "NOT SELECTED" for key, _ in GROUPS},
              "tests": [], "ide_commands": command_catalogue(), "status": "FAIL",
              "host_status": "NOT RUN", "host_features": host_feature_catalogue(), "flash_status": "NOT RUN",
              "mode": "automatic" if config.get("full_auto") else "manual"}
    for group, reason in config.get("blocked_groups", {}).items():
        report["groups"][group] = "BLOCKED"
        report["tests"].append({"group": group, "name": reason, "status": "BLOCKED"})
    for group, reason in config.get("not_applicable_groups", {}).items():
        report["groups"][group] = "NOT APPLICABLE"
        report["tests"].append({"group": group, "name": reason, "status": "NOT APPLICABLE"})
    session = None
    created = False
    started_webrepl = False
    wlan_was_active = None
    joined = False
    wifi_ip = None
    password = config.get("webrepl_password", "")
    receipt = config.get("flash_receipt")
    observed_flash = None
    initial_runtime = None

    def require_same_usb():
        current = inventory()
        if config.get("enrollment") is not None and config["enrollment"].resolve(current) != (port, config.get("debug_port", "")):
            raise RuntimeError("Enrolled interface changed during qualification")
        if usb_identity(selected_port(port, current)) != identity:
            raise RuntimeError("Selected USB board identity changed; reconnect and start a new run")

    def open_session():
        require_same_usb()
        s = Session(port)
        try:
            s.event("connected")
            validate_identity(profile, s.code("import os,sys; print(sys.implementation.name); print(os.uname())"))
            return s
        except Exception:
            s.close()
            raise

    def close_session():
        nonlocal session
        if session:
            s, session = session, None
            s.close()

    def check(group, name, action, sensitive=False):
        row = {"group": group, "name": name, "status": "FAIL"}
        report["tests"].append(row)
        start = time.monotonic()
        emit("Starting " + name)
        try:
            row["evidence"] = action()
            row["status"] = "PASS"
        except Exception as exc:
            row["error"] = type(exc).__name__ + (": see selected network settings" if sensitive else ": " + str(exc))
        finally:
            row["seconds"] = round(time.monotonic() - start, 3)
            emit(name + ": " + row["status"] + (" - " + row["error"] if "error" in row else ""))
        return row["status"] == "PASS"

    def backend(*args):
        require_same_usb()
        return run_process([sys.executable, str(BACKEND), "--python", sys.executable,
                            *args], emit, timeout=180)

    try:
        if config.get("full_auto"):
            emit("Starting full software qualification (Python + actual VS Code extension host)")
            host_dir = run_dir / "host"
            try:
                run_process([sys.executable, str(Path(__file__).with_name("qualify.py")),
                             "--report-dir", str(host_dir)], emit, timeout=2400)
                report["host_status"] = "PASS"
            except Exception as exc:
                report["host_status"] = "FAIL"
                emit("Host qualification failed: " + str(exc))
            host_json = host_dir / "report.json"
            if host_json.is_file():
                try:
                    host = json.loads(host_json.read_text(encoding="utf-8"))
                    if host.get("commit") != report["commit"] or host.get("mode") != "full":
                        raise ValueError("Host evidence is not for this full run")
                    if not exact_ids(host["features"], [f["id"] for f in host_feature_catalogue()], "id"):
                        raise ValueError("Host feature evidence incomplete")
                    report["host_features"] = host["features"]
                    evidence = host.get("ide_commands", [])
                    if not exact_ids(evidence, [c["command"] for c in report["ide_commands"]], "command"):
                        raise ValueError("Host command evidence incomplete")
                    by_command = {c["command"]: c for c in evidence}
                    for command in report["ide_commands"]:
                        row = by_command[command["command"]]
                        for field in ("registration_status", "host_command_status"):
                            if row.get(field) not in ("PASS", "FAIL", "NOT RUN"):
                                raise ValueError("Invalid host command evidence")
                            command[field] = row[field]
                    report["host_report"] = "host/index.html"
                    if host.get("status") != "AUTOMATED CHECKS PASS":
                        report["host_status"] = "FAIL"
                except (ValueError, KeyError, OSError):
                    report["host_status"] = "FAIL"
            else:
                report["host_status"] = "FAIL"
            # Host failure is recorded, but still collect live hardware evidence.
            if subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip() != report["commit"]:
                raise RuntimeError("Source commit changed during qualification")
        session = open_session()
        initial_runtime = runtime_identity(session, profile)
        report["runtime_start"] = initial_runtime
        report["identity"] = "MicroPython board profile verified over USB"
        if receipt is not None:
            report["flash_status"] = "FAIL"
            observed_flash = initial_runtime
            if not flash_receipt_matches(receipt, profile, report["commit"], observed_flash):
                raise RuntimeError("Flash receipt does not match board or source commit")
            report["flash_evidence"] = dict(receipt, observed_firmware=observed_flash["firmware_identity"])
            report["flash_status"] = "VERIFIED — CORE TEST PENDING"
        close_session()
        if enabled.intersection({"core", "debug"}):
            source = run_dir / "hardware.json"
            cmd = [sys.executable, str(Path(__file__).with_name("hardware.py")),
                   "--port", port, "--board", PROFILES[profile][0],
                   "--confirm-dedicated-board", "--cycles", str(cycles), "--files",
                   "--report-path", str(source)]
            if "debug" in enabled:
                cmd += ["--debug-port", config["debug_port"], "--debug-execution"]
            # The existing runner always executes USB core first.
            require_same_usb()
            check("core", "Production hardware qualification", lambda: run_process(cmd, emit, timeout=3600))
            # The unique report path prevents previous runs from supplying stale evidence.
            row = report["tests"][-1]
            if source.exists():
                data = json.loads(source.read_text(encoding="utf-8"))
                row["evidence"] = data
                if not validate_hardware_evidence(data, report, "debug" in enabled):
                    row["status"] = "FAIL"
                    row["error"] = "Hardware evidence failed or does not match this run"
            else:
                row["status"] = "FAIL"
                row["error"] = "No current hardware evidence report was produced"
            if "debug" in enabled:
                report["groups"]["debug"] = row["status"]
            report["groups"]["core"] = row["status"]
        if enabled.intersection({"project", "package", "wifi", "remote"}):
            session = open_session()
            if enabled.intersection({"project", "package", "remote"}):
                session.code("import os; os.mkdir(" + repr(remote) + ")")
                created = True
        if "project" in enabled:
            def project_test():
                main = generate_project(run_dir / "project", profile, port,
                                        config["debug_port"] if "debug" in enabled else "")
                close_session()
                try:
                    backend("upload", "--port", port, "--source", str(main / "main.py"),
                            "--dest", remote, "--overwrite")
                    backend("rename", "--port", port, "--src", remote + "/main.py",
                            "--dest", remote + "/renamed.py")
                finally:
                    reopen()
                path = remote + "/renamed.py"
                expected = (main / "main.py").read_text(encoding="utf-8")
                verify_uploaded_bytes(session, path, (main / "main.py").read_bytes())
                if session.code("exec(open(" + repr(path) + ").read())").strip() != "42":
                    raise RuntimeError("Uploaded code execution mismatch")
                changed = expected.replace("worker(41)", "worker(99)")
                (main / "main.py").write_text(changed, encoding="utf-8")
                close_session()
                try:
                    # Exercise production upload again, then replace only our fixture.
                    backend("upload", "--port", port, "--source", str(main / "main.py"),
                            "--dest", remote, "--overwrite")
                finally:
                    reopen()
                session.code("import os; os.remove(" + repr(path) + "); os.rename(" +
                             repr(remote + "/main.py") + "," + repr(path) + ")")
                verify_uploaded_bytes(session, path, (main / "main.py").read_bytes())
                if session.code("exec(open(" + repr(path) + ").read())").strip() != "100":
                    raise RuntimeError("Updated code execution mismatch")
                session.code("import os; os.mkdir(" + repr(remote + "/empty") + "); os.rmdir(" +
                             repr(remote + "/empty") + "); os.remove(" + repr(path) + ")")
                session.code("import os; assert 'renamed.py' not in os.listdir(" + repr(remote) + ")")
                return "Generated local project; production upload/rename; run 42 -> 100; removed fixture"
            def reopen():
                nonlocal session
                session = open_session()
            check("project", "Project fixture and CRUD", project_test)
        if "wifi" in enabled:
            def wifi_test():
                nonlocal wlan_was_active, joined, wifi_ip
                state = session.code("import network; _hil_sta=network.WLAN(network.STA_IF); print(int(_hil_sta.active()),int(_hil_sta.isconnected()))").strip().split()
                wlan_was_active, connected = map(int, state)
                scan = node_request("scan-script")
                result = node_request("parse-scan", raw=session.code(scan["script"]))
                if config.get("ssid") and not connected:
                    # Credentials only in memory / daemon stdin, never in process arguments or reports.
                    joined = True
                    session.code("_hil_sta.active(True); _hil_sta.connect(" + repr(config["ssid"]) +
                                 "," + repr(config.get("wifi_password", "")) + ")")
                if connected or joined:
                    for _ in range(20):
                        raw = session.code("print(_hil_sta.ifconfig()[0] if _hil_sta.isconnected() else '')").strip()
                        if re.fullmatch(r"(?:[0-9]{1,3}\.){3}[0-9]{1,3}", raw) and raw != "0.0.0.0":
                            wifi_ip = raw
                            break
                        time.sleep(0.5)
                if not wifi_ip:
                    raise RuntimeError("Wi-Fi scan finished but connection not established")
                return {"access_points": result["count"], "connected": True}
            check("wifi", "Wi-Fi scan and connection", wifi_test, sensitive=True)
        if "package" in enabled:
            def package_test():
                if not session:
                    raise RuntimeError("USB session not available after earlier failure")
                session.code("import os; os.mkdir(" + repr(remote + "/lib") + ")")
                close_session()
                try:
                    backend("mip", "--port", port, "--package", "umqtt.simple",
                            "--dest", remote + "/lib")
                finally:
                    reopen_for_package()
                output = session.code("import sys; sys.path.insert(0," + repr(remote + "/lib") +
                                      ")\ntry:\n import umqtt.simple as _hil_mqtt\n print(int(hasattr(_hil_mqtt,'MQTTClient')))\nfinally:\n sys.path.remove(" +
                                      repr(remote + "/lib") + ")")
                # Assert files actually landed in owned destination, not just an existing import.
                files = session.code("import os; print(os.listdir(" + repr(remote + "/lib/umqtt") + "))")
                if output.strip() != "1" or not ("simple.py" in files or "simple.mpy" in files):
                    raise RuntimeError("Package import or destination verification failed")
                return "Production MIP install into owned directory; MQTTClient import verified"
            def reopen_for_package():
                nonlocal session
                session = open_session()
            check("package", "Download and import umqtt.simple", package_test)
        if "remote" in enabled:
            def remote_test():
                nonlocal started_webrepl
                if not wifi_ip:
                    raise RuntimeError("No verified board IP")
                status_script = node_request("status-script")["script"]
                status = node_request("parse-status", raw=session.code(status_script))
                if status["ip"] != wifi_ip:
                    raise RuntimeError("USB-reported IP mismatch")
                if status["state"] == "STOPPED":
                    if session.code("import webrepl; print(int(hasattr(webrepl,'stop')))").strip() != "1":
                        raise RuntimeError("Cannot safely stop runtime WebREPL after test")
                    started_webrepl = True
                    script = node_request("start-script", password=password)["script"]
                    result = node_request("parse-start", raw=session.code(script))
                    if result["ip"] != wifi_ip:
                        raise RuntimeError("WebREPL startup IP mismatch")
                elif status["state"] != "RUNNING":
                    raise RuntimeError("Unknown WebREPL state; refusing to change it")
                close_session()
                # Real extension JS client, exact nonce response; reconnect twice.
                for _ in range(2):
                    if node_request("remote-run", host=wifi_ip, password=password).get("ok") is not True:
                        raise RuntimeError("WebREPL login or execution failed")
                return "Production WebReplClient authenticated and executed a nonce twice"
            authenticated = check("remote", "WebREPL login / run / reconnect", remote_test, sensitive=True)
            if authenticated:
                sys.path.insert(0, str(ROOT / "src"))
                from mps_backend import WebReplConnection
                sample = bytes(range(256)) * 2
                target = remote + "/wireless.bin"

                def wireless_upload():
                    with tempfile.TemporaryDirectory() as tmp:
                        source = Path(tmp) / "payload.bin"
                        source.write_bytes(sample)
                        conn = WebReplConnection(wifi_ip, password)
                        try:
                            conn.connect()
                            if conn.upload_file(source, target) != 0:
                                raise RuntimeError("Wireless upload failed")
                            rc, data, _ = conn.exec_code(
                                "import binascii; print(binascii.hexlify(open(" + repr(target) +
                                ",'rb').read()).decode())", stream_stdout=False)
                            if rc != 0 or data.strip().decode() != sample.hex():
                                raise RuntimeError("Uploaded bytes differ")
                        finally:
                            conn.close()
                    return hashlib.sha256(sample).hexdigest()

                def wireless_download():
                    with tempfile.TemporaryDirectory() as tmp:
                        conn = WebReplConnection(wifi_ip, password)
                        try:
                            conn.connect()
                            output = Path(tmp) / "download.bin"
                            if conn.get_file(target, output) != 0 or output.read_bytes() != sample:
                                raise RuntimeError("Wireless download integrity failed")
                        finally:
                            conn.close()
                    return hashlib.sha256(sample).hexdigest()

                uploaded = check("remote", "Wireless upload and byte verification", wireless_upload, sensitive=True)
                if not hasattr(WebReplConnection, "get_file"):
                    # Expose the real production gap; never substitute raw readback as download evidence.
                    report["tests"].append({"group": "remote", "name": "Wireless download",
                                            "status": "FAIL", "error": "Production WebReplConnection.get_file is missing"})
                    emit("Wireless download: FAIL — production get_file method missing")
                elif uploaded:
                    check("remote", "Wireless download integrity", wireless_download, sensitive=True)
                else:
                    report["tests"].append({"group": "remote", "name": "Wireless download",
                                            "status": "NOT RUN", "error": "Upload prerequisite failed"})
            else:
                report["tests"].append({"group": "remote", "name": "Wireless transfer",
                                        "status": "NOT RUN", "error": "Authentication prerequisite failed"})
    except Exception as exc:
        report["error"] = type(exc).__name__ + ": " + str(exc)
        emit(report["error"])
    finally:
        cleanup = []
        if started_webrepl:
            cleanup.append(("runtime WebREPL", "import webrepl; webrepl.stop(); webrepl.listen_s = None; webrepl.client_s = None"))
        if created:
            cleanup.append(("owned files", cleanup_script(remote)))
        if joined or wlan_was_active == 0:
            cleanup.append(("Wi-Fi state", "import network; _hil_sta=network.WLAN(network.STA_IF)\n" +
                            ("_hil_sta.disconnect()\n" if joined else "") +
                            ("_hil_sta.active(False)\n" if wlan_was_active == 0 else "")))
        failures = []
        if cleanup:
            try:
                if not session:
                    session = open_session()
            except Exception:
                failures.append("USB reattach")
            if session:
                for name, script in cleanup:
                    try:
                        session.code(script)
                    except Exception:
                        failures.append(name)
        if failures:
            report["cleanup_error"] = "Cleanup failed: " + ", ".join(failures) + "; owned path: " + remote
            emit(report["cleanup_error"])
        try:
            close_session()
        except Exception:
            report["cleanup_error"] = "REPL close failed; inspect port ownership"
        for group, _ in GROUPS:
            rows = [r for r in report["tests"] if r["group"] == group]
            if rows and report["groups"][group] not in ("BLOCKED", "NOT APPLICABLE"):
                report["groups"][group] = "PASS" if all(r["status"] == "PASS" for r in rows) else "FAIL"
        if not report.get("error") and not report.get("cleanup_error") and all(
                report["groups"][g] == "PASS" for g in enabled):
            report["status"] = "SELECTED BACKEND CHECKS PASS"
        if initial_runtime is not None:
            try:
                final_session = open_session()
                try:
                    report["runtime_end"] = runtime_identity(final_session, profile)
                finally:
                    final_session.close()
                if report["runtime_end"] != initial_runtime:
                    raise RuntimeError("Board or firmware changed during regression")
            except Exception as exc:
                report["status"] = "FAIL"
                report["error"] = "Final identity check failed: " + str(exc)
        try:
            end_commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
            if end_commit != report["commit"]:
                raise RuntimeError("Source commit changed during physical qualification")
            if subprocess.check_output(["git", "status", "--porcelain"], cwd=ROOT, text=True).strip():
                report["working_tree"] = "dirty"
        except Exception as exc:
            report["status"] = "FAIL"
            report["error"] = "Source evidence invalid: " + str(exc)
        if receipt is not None and observed_flash is not None and report.get("flash_evidence"):
            if (report["groups"]["core"] == "PASS" and not report.get("error") and
                    not report.get("cleanup_error") and report["working_tree"] == "clean"):
                try:
                    probe_session = open_session()
                    try:
                        final = runtime_identity(probe_session, profile)
                    finally:
                        probe_session.close()
                    if final != observed_flash:
                        raise RuntimeError("Post-test firmware or board identity changed")
                    if subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip() != report["commit"]:
                        raise RuntimeError("Source commit changed after flash")
                    if subprocess.check_output(["git", "status", "--porcelain"], cwd=ROOT, text=True).strip():
                        raise RuntimeError("Source tree changed after flash")
                    report["flash_status"] = "PASS"
                    report["flash_evidence"]["post_flash_qualification"] = "PASS"
                except Exception as exc:
                    report["flash_status"] = "FAIL"
                    report["flash_evidence"]["post_flash_qualification"] = "FAIL"
                    report["flash_evidence"]["error"] = str(exc)
            elif report["groups"]["core"] == "FAIL" or report.get("error") or report.get("cleanup_error"):
                report["flash_status"] = "FAIL"
                report["flash_evidence"]["post_flash_qualification"] = "FAIL"
        report["finished_ns"] = time.time_ns()
        report["overall"] = coverage_outcome(report)
        out = run_dir / "report.json"
        temporary = out.with_suffix(".tmp")
        temporary.write_text(json.dumps(report, indent=2), encoding="utf-8")
        os.replace(temporary, out)
        page = run_dir / "index.html"
        write_html_report(report, page)
        emit("Result: " + report["status"] + "\nReport: " + str(page))
    return report, page
