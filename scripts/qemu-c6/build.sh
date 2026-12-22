#!/usr/bin/env bash
# Build the standalone native C6 candidate; no existing simulator is replaced.
set -euo pipefail
script_dir="$(cd "$(dirname "$0")" && pwd)"
work="$(mkdir -p "$1" && cd "$1" && pwd)"
revision=093b0c343e5457f16ead57d89cf2a75361cf3acf
src="$work/source"
test ! -e "$src"
git init "$src"
git -C "$src" remote add origin https://github.com/espressif/qemu.git
git -C "$src" fetch --depth=1 origin "$revision"
git -C "$src" checkout --detach FETCH_HEAD
test "$(git -C "$src" rev-parse HEAD)" = "$revision"
git -C "$src" apply --check "$script_dir/esp32c6-micropython.patch"
git -C "$src" apply "$script_dir/esp32c6-micropython.patch"
mkdir "$src/build"
cd "$src/build"
../configure --target-list=riscv32-softmmu --without-default-features \
  --enable-tcg --enable-fdt=system --enable-slirp --enable-gcrypt \
  --disable-werror --disable-docs --disable-tools --disable-user
ninja -j "${MPS_QEMU_JOBS:-4}" qemu-system-riscv32
cd "$script_dir"
python3 package.py "$src" "$work"
