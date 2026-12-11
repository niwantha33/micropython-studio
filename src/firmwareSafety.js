'use strict';

// A detected runtime board is a selection guard, not proof of physical
// hardware or of the integrity of the image that a delegated tool chooses.
const IDENTIFIER = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,79}$/;
const PORT = /^(?:COM[1-9][0-9]*|\/dev\/[A-Za-z0-9_./:-]+)$/i;
function validVersion(value, allowPreview) {
    return typeof value === 'string' &&
        (value === 'stable' || (allowPreview && value === 'preview') || /^\d+\.\d+\.\d+$/.test(value));
}
function field(value) {
    return typeof value === 'string' ? value.trim() : '';
}
function boardPort(row) {
    return field(row && (row.serialport || row.port));
}
function selectDetectedBoard(row, rows) {
    if (!row || !Array.isArray(rows)) return null;
    const port = boardPort(row);
    const board = field(row.board || row.board_id);
    const variant = field(row.variant || row.board_variant);
    if (!PORT.test(port) || port.includes('..') || !IDENTIFIER.test(board) ||
        /^(unknown|none|n\/a|generic)$/i.test(board) || (variant && !IDENTIFIER.test(variant))) return null;
    if (rows.filter(other => boardPort(other).toLowerCase() === port.toLowerCase()).length !== 1) return null;
    return { port, board, variant, serial: field(row.serial_number || row.serialNumber || row.unique_id) };
}
function sameDetectedBoard(a, b) {
    return Boolean(a && b && a.port === b.port && a.board === b.board &&
        a.variant === b.variant && a.serial === b.serial);
}
module.exports = { validVersion, selectDetectedBoard, sameDetectedBoard };
