#!/usr/bin/env python3
"""Prepare disposable, pinned upstream checkouts for Studio UART NOR firmware."""
import argparse
import pathlib
import shutil
import subprocess
import sys

HERE = pathlib.Path(__file__).resolve().parent
REF = "a129b2fba1a3348088c94d0462eef16d20874dea"


def replace(path, old, new):
    data = path.read_text(encoding="utf-8")
    if data.count(old) != 1:
        raise SystemExit(f"Unexpected source anchor in {path}")
    path.write_text(data.replace(old, new, 1), encoding="utf-8")


def check_source(source, ref):
    actual = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=source, text=True).strip()
    expected = subprocess.check_output(["git", "rev-parse", ref + "^{commit}"], cwd=source, text=True).strip()
    if actual != expected or subprocess.check_output(["git", "status", "--porcelain", "--untracked-files=no"], cwd=source, text=True).strip():
        raise SystemExit(f"Use a clean disposable checkout at {ref}: {source}")


def prepare_arm(source):
    port = source / "ports/qemu"
    # Enable LittleFS and provide an exact virtual board identity, without
    # changing the physical-board firmware or enabling semihosting.
    config = port / "mpconfigport.h"
    replace(config, "#define MICROPY_VFS                 (1)", """#define MICROPY_VFS                 (1)
#define MICROPY_PY_OS_UNAME        (1)
#define MICROPY_PY_OS_SYNC         (1)
#define MICROPY_MPS_VNOR           (1)""")
    # QEMU MPS2 has no wall-clock RTC. LittleFS links this HAL symbol even
    # when the guest mounts the disk with mtime=False; zero denotes no time.
    replace(port / "mphalport.c", "mp_uint_t mp_hal_ticks_cpu(void) {", """uint64_t mp_hal_time_ns(void) {
    return 0;
}

mp_uint_t mp_hal_ticks_cpu(void) {""")
    mod = source / "extmod/modmachine.c"
    replace(mod, "// Miscellaneous functions.", """// Miscellaneous functions.
    #if MICROPY_MPS_VNOR
    { MP_ROM_QSTR(MP_QSTR_unique_id), MP_ROM_PTR(&mps_vnor_unique_id_obj) },
    #endif""")
    replace(mod, "#if MICROPY_PY_MACHINE_BARE_METAL_FUNCS\n\nstatic mp_obj_t machine_unique_id", """#if MICROPY_MPS_VNOR
static mp_obj_t mps_vnor_unique_id(void) {
    mp_obj_t module = mp_import_name(MP_QSTR_mps_vnor, mp_const_none, MP_OBJ_NEW_SMALL_INT(0));
    return mp_call_function_0(mp_load_attr(module, MP_QSTR_uid));
}
static MP_DEFINE_CONST_FUN_OBJ_0(mps_vnor_unique_id_obj, mps_vnor_unique_id);
#endif

#if MICROPY_PY_MACHINE_BARE_METAL_FUNCS

static mp_obj_t machine_unique_id""")
    main = port / "main.c"
    replace(main, "        mp_init();", """        mp_init();
        if (pyexec_frozen_module("mps_vnor_boot.py", false)) {
            int ret = pyexec_file_if_exists("boot.py");
            if (pyexec_mode_kind == PYEXEC_MODE_FRIENDLY_REPL && ret != 0) {
                pyexec_file_if_exists("main.py");
            }
        }""")
    for name in ("mps_vnor.py", "mps_vnor_boot.py"):
        shutil.copyfile(HERE / "qemu-boards" / name, port / name)
    return port


def prepare_s3(source, idf):
    port = source / "ports/esp32"
    check_source(idf, "b774170ff46c393eeb5e495ea37936038d3f4f4f")
    # Only the QEMU candidate: omit the two startup operations already known
    # to fail in the pinned emulator. The UART NOR driver replaces SPI VFS,
    # not arbitrary flash or NVS APIs.
    replace(idf / "components/esp_adc/adc_common.c",
            "static __attribute__((constructor)) void adc_hw_calibration(void)\n{",
            "static __attribute__((constructor)) void adc_hw_calibration(void)\n{\n    return;")
    replace(port / "main.c", "    MICROPY_BOARD_STARTUP();", "    /* Studio QEMU: no physical flash/NVS startup. */")
    for name in ("mps_vnor.py", "mps_vnor_boot.py"):
        shutil.copyfile(HERE / "qemu-boards" / name, port / "modules" / name)
    # Same retry/visible-failure boot as ARM: one stale byte or slow first
    # transaction must not leave the S3 REPL without a filesystem.
    shutil.copyfile(HERE / "qemu-boards" / "mps_vnor_boot.py",
                    port / "modules/_boot.py")
    # Pinned upstream ports/esp32/boards/manifest.py freezes the whole
    # $(PORT_DIR)/modules directory, so the mps_vnor modules copied above
    # are frozen with _boot.py; there is no explicit "_boot.py" list entry
    # to extend. Fail loudly if upstream ever changes that freeze shape,
    # instead of searching for a list that does not exist.
    board_manifest = (port / "boards/manifest.py").read_text(encoding="utf-8")
    if 'freeze("$(PORT_DIR)/modules")' not in board_manifest:
        raise SystemExit(
            "ESP32 board manifest no longer freezes $(PORT_DIR)/modules; "
            "mps_vnor freeze wiring must be updated")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("micropython", type=pathlib.Path)
    parser.add_argument("--target", required=True, choices=["mps2-an385", "mps2-an386", "mps2-an500", "esp32s3"])
    parser.add_argument("--idf", type=pathlib.Path)
    parser.add_argument("--output", type=pathlib.Path, required=True)
    args = parser.parse_args()
    source = args.micropython.resolve()
    check_source(source, REF)
    if args.target.startswith("mps2"):
        # Existing builder verifies the clean source before applying its UART
        # patch. It then applies the VFS-specific patch in the same checkout.
        subprocess.run([sys.executable, str(HERE / "build-qemu-2.9-firmware.py"), str(source),
                        "--target", args.target, "--output", str(args.output), "--virtual-nor"], check=True)
    else:
        if not args.idf:
            parser.error("--idf is required for ESP32-S3")
        prepare_s3(source, args.idf.resolve())
        subprocess.run(["make", "-C", str(source / "mpy-cross"), "-j4"], check=True)
        subprocess.run(["make", "-C", str(source / "ports/esp32"),
                        "BOARD=ESP32_GENERIC_S3", "BUILD=build-mps-vnor", "-j4"], check=True)
        args.output.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source / "ports/esp32/build-mps-vnor/firmware.bin", args.output)


if __name__ == "__main__":
    main()
