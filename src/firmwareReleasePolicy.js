'use strict';
// Main: restore the existing manual ESP tool for owner hardware testing.
// The legacy Pico writer and automatic/managed firmware installation stay locked.
// No workspace, settings, environment variable or webview override.
// Public release approval remains blocked until FW-09 is reviewed.
const DESTRUCTIVE_FIRMWARE_ENABLED = false;
const ESP_EXPERT_FIRMWARE_ENABLED = true;
const BLOCKED_MESSAGE = 'Firmware flash and erase are disabled in this release pending physical hardware qualification. Download the exact board firmware and follow the publisher instructions.';
function destructiveFirmwareAllowed() { return DESTRUCTIVE_FIRMWARE_ENABLED; }
function requireDestructiveFirmwareAllowed() {
    if (!destructiveFirmwareAllowed()) throw new Error(BLOCKED_MESSAGE);
}
function espExpertFirmwareAllowed() { return ESP_EXPERT_FIRMWARE_ENABLED; }
function requireEspExpertFirmwareAllowed() {
    if (!espExpertFirmwareAllowed()) throw new Error(BLOCKED_MESSAGE);
}
module.exports = { destructiveFirmwareAllowed, requireDestructiveFirmwareAllowed,
    espExpertFirmwareAllowed, requireEspExpertFirmwareAllowed, BLOCKED_MESSAGE };
