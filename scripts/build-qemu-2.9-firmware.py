#!/usr/bin/env python3
"""Build the isolated 2.9 UART-only firmware from an exact upstream checkout."""
import argparse
import hashlib
import pathlib
import shutil
import runpy
import subprocess

REF = "a129b2fba1a3348088c94d0462eef16d20874dea"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("micropython", type=pathlib.Path, help="Disposable upstream MicroPython checkout")
    parser.add_argument("--target", choices=["mps2-an385", "mps2-an386", "mps2-an500"], default="mps2-an385")
    parser.add_argument("--jobs", type=int, default=4)
    parser.add_argument("--output", type=pathlib.Path, required=True)
    parser.add_argument("--virtual-nor", action="store_true")
    args = parser.parse_args()
    source = args.micropython.resolve()
    if subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=source, text=True).strip() != REF:
        raise SystemExit("Wrong upstream MicroPython commit")
    if subprocess.check_output(["git", "status", "--porcelain", "--untracked-files=no"], cwd=source, text=True).strip():
        raise SystemExit("Supply a clean, disposable source checkout")
    patch = pathlib.Path(__file__).resolve().parent / "qemu-boards/console-interrupt.patch"
    subprocess.run(["git", "apply", "--unidiff-zero", "--check", str(patch)], cwd=source, check=True)
    subprocess.run(["git", "apply", "--unidiff-zero", str(patch)], cwd=source, check=True)
    startup = source / "ports/qemu/mcu/arm/startup.c"
    text = startup.read_text(encoding="utf-8")
    for old, new in [
        ("    mp_semihosting_init();", "    /* Studio uses UART0; host semihosting is intentionally disabled. */"),
        ("    mp_semihosting_exit(status);", "    (void)status;"),
    ]:
        if text.count(old) != 1:
            raise SystemExit("Unexpected semihosting startup anchor")
        text = text.replace(old, new, 1)
    startup.write_text(text, encoding="utf-8")
    board = {"mps2-an385": "MPS2_AN385", "mps2-an386": "MPS2_AN386",
             "mps2-an500": "MPS2_AN500_UART"}[args.target]
    if args.target != "mps2-an385":
        config = pathlib.Path(__file__).resolve().parent / "qemu-boards" / board / "mpconfigboard.mk"
        destination = source / "ports/qemu/boards" / board
        destination.mkdir(exist_ok=True)
        shutil.copyfile(config, destination / "mpconfigboard.mk")
    if args.virtual_nor:
        runpy.run_path(str(pathlib.Path(__file__).resolve().parent / "build-simulator-vfs.py"))["prepare_arm"](source)
    build = {"mps2-an385": "build-mps29", "mps2-an386": "build-mps386",
             "mps2-an500": "build-mps500-uart"}[args.target]
    jobs = f"-j{args.jobs}"
    subprocess.run(["make", "-C", str(source / "mpy-cross"), jobs], check=True)
    extra = []
    if args.virtual_nor:
        manifest = source / "ports/qemu/mps_vnor_manifest.py"
        manifest.write_text('freeze(".", ("mps_vnor.py", "mps_vnor_boot.py"))\n', encoding="utf-8")
        extra = ["MICROPY_VFS_LFS2=1", f"FROZEN_MANIFEST={manifest}"]
    subprocess.run(["make", "-C", str(source / "ports/qemu"), f"BOARD={board}",
                    f"BUILD={build}", "MICROPY_HEAP_SIZE=524288",
                    "MICROPY_STACK_SIZE=32768", *extra, jobs], check=True)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    objcopy = shutil.which("arm-none-eabi-objcopy")
    if not objcopy:
        raise SystemExit("Missing ARM objcopy")
    subprocess.run([objcopy, "--strip-all" if args.target == "mps2-an385" else "--strip-debug", str(source / "ports/qemu" / build / "firmware.elf"),
                    str(args.output)], check=True)
    print("SHA-256:", hashlib.sha256(args.output.read_bytes()).hexdigest())


if __name__ == "__main__":
    main()

