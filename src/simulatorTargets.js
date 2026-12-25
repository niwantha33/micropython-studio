'use strict';

// Machine names are QEMU board models. A target is selectable only when its
// firmware is pinned in the release manifest and its backend is implemented.
const TARGETS = Object.freeze([
    { id: 'mps2-an385', label: 'Cortex-M3', board: 'Arm MPS2 AN385', cpu: 'cortex-m3', backend: 'qemu-arm' },
    { id: 'mps2-an386', label: 'Cortex-M4', board: 'Arm MPS2 AN386', cpu: 'cortex-m4', backend: 'qemu-arm' },
    { id: 'mps2-an500', label: 'Cortex-M7', board: 'Arm MPS2 AN500', cpu: 'cortex-m7', backend: 'qemu-arm' },
    { id: 'esp32', label: 'ESP32', board: 'Espressif ESP32', backend: 'qemu-xtensa' },
    { id: 'esp32s3', label: 'ESP32-S3', board: 'Espressif ESP32-S3', backend: 'qemu-xtensa' },
    { id: 'esp32c3', label: 'ESP32-C3', board: 'Espressif ESP32-C3', backend: 'qemu-riscv32' },
    { id: 'esp32c6', label: 'ESP32-C6', board: 'Espressif ESP32-C6', backend: 'qemu-riscv32-c6' },
    { id: 'rp2040', label: 'Pico', board: 'RP2040', backend: 'rp2040-emulator' },
    { id: 'rp2350', label: 'Pico 2', board: 'RP2350', backend: 'rp2350-emulator' }
]);
const DEFAULT_TARGET = 'mps2-an385';
function getTarget(id = DEFAULT_TARGET) {
    const target = TARGETS.find(item => item.id === id);
    if (!target) throw new Error('Unknown simulator target: ' + id);
    return target;
}
function isTargetEnabled(target, manifest) {
    if (manifest?.enabled !== true) return false;
    if (target.id === DEFAULT_TARGET) return !!manifest.firmware;
    const entry = manifest.targets?.[target.id];
    if (!entry?.firmware) return false;
    if (target.backend === 'qemu-arm') return true;
    if (entry.qualification !== 'qualified') return false;
    // C6 requires a distinct, newer binary and its own host qualification.
    // It must never fall back to the C3 package or an unsupported platform.
    if (target.id === 'esp32c6') {
        const asset = manifest.backends?.[target.backend]?.[process.platform];
        return Boolean(asset && asset.arch === process.arch && asset.qualification === 'qualified');
    }
    return target.backend.startsWith('rp') || !!manifest.backends?.[target.backend];
}
module.exports = { TARGETS, DEFAULT_TARGET, getTarget, isTargetEnabled };
