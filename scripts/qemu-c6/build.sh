#!/usr/bin/env bash
# Build the standalone native C6 candidate; no existing simulator is replaced.
set -euo pipefail
script_dir="$(cd "$(dirname "$0")" && pwd)"
work="$(mkdir -p "$1" && cd "$1" && pwd)"
revision=093b0c343e5457f16ead57d89cf2a75361cf3acf
src="$work/source"
test ! -e "$src"
git init "$src"
git -C "$src" config core.autocrlf false
git -C "$src" remote add origin https://github.com/espressif/qemu.git
git -C "$src" fetch --depth=1 origin "$revision"
git -C "$src" checkout --detach FETCH_HEAD
test "$(git -C "$src" rev-parse HEAD)" = "$revision"
python3 -c 'import hashlib,sys; assert hashlib.sha256(open(sys.argv[1],"rb").read()).hexdigest()=="bc152fd021b1db101eab982e8260810261954ade4c7c1e9c1f311708badbadaf", "C6 patch checksum mismatch (check checkout line endings)"' "$script_dir/esp32c6-micropython.patch"
git -C "$src" apply --check "$script_dir/esp32c6-micropython.patch"
git -C "$src" apply "$script_dir/esp32c6-micropython.patch"
mkdir "$src/build"
cd "$src/build"
../configure --target-list=riscv32-softmmu --without-default-features \
  --enable-tcg --enable-fdt=system --disable-slirp --enable-gcrypt \
  --disable-werror --disable-docs --disable-tools --disable-user
target=qemu-system-riscv32
case "$(uname -s)" in MINGW*|MSYS*|UCRT*) target="$target.exe";; esac
ninja -j "${MPS_QEMU_JOBS:-4}" "$target"
cd "$script_dir"
python3 package.py "$src" "$work"
# Preserve the complete patched build inputs (including downloaded Meson
# subprojects) alongside each exact runtime. Do not include build objects.
cp "$script_dir/build.sh" "$src/MPS-build.sh"
cp "$script_dir/package.py" "$src/MPS-package.py"
cp "$script_dir/esp32c6-micropython.patch" "$src/MPS-source.patch"
cp "$script_dir/README.md" "$src/MPS-build-notes.md"
case "$(uname -s)" in
  MINGW*|MSYS*|UCRT*) host=windows ;;
  *) host=linux ;;
esac
tar --exclude=source/build --exclude=.git -czf "$work/qemu-c6-$host-source.tar.gz" -C "$work" source
