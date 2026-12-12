'use strict';
// Release 2.8.0 policy: no firmware mutation in the shipped extension.
// No workspace, settings, environment variable or webview override.
// Future enablement requires a reviewed source change and FW-09 evidence.
const DESTRUCTIVE_FIRMWARE_ENABLED = false;
const BLOCKED_MESSAGE = 'Firmware flash and erase are disabled in this release pending physical hardware qualification. Download the exact board firmware and follow the publisher instructions.';
function destructiveFirmwareAllowed() { return DESTRUCTIVE_FIRMWARE_ENABLED; }
function requireDestructiveFirmwareAllowed() {
    if (!destructiveFirmwareAllowed()) throw new Error(BLOCKED_MESSAGE);
}
module.exports = { destructiveFirmwareAllowed, requireDestructiveFirmwareAllowed, BLOCKED_MESSAGE };
