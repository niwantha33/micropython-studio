'use strict';

const { normalizeSerialPort, samePort } = require('./devicePortSelection');

// Enumeration is passive: USB IDs identify vendors/interfaces, not the exact
// board, firmware or whether a CDC interface is the REPL.
const VENDORS = {
    '2e8a': 'Raspberry Pi USB', '0403': 'FTDI serial',
    '10c4': 'CP210x serial', '1a86': 'CH340 serial',
    '303a': 'Espressif USB', '0483': 'STMicroelectronics USB',
    '239a': 'Adafruit USB'
};

function parseOnboardingPorts(stdout) {
    const result = [];
    for (const line of String(stdout || '').split(/\r?\n/)) {
        const [raw, , id] = line.trim().split(/\s+/);
        if (!/^(?:COM[1-9][0-9]*|\/dev\/[A-Za-z0-9._/+:-]+)$/i.test(raw || '')) continue;
        const port = normalizeSerialPort(raw);
        if (result.some(item => samePort(item.port, port))) continue;
        const vidpid = /^[0-9a-f]{4}:[0-9a-f]{4}$/i.test(id || '') ? id.toLowerCase() : '0000:0000';
        result.push({
            port, vidpid,
            description: Object.prototype.hasOwnProperty.call(VENDORS, vidpid.slice(0, 4))
                ? VENDORS[vidpid.slice(0, 4)] : 'Serial interface'
        });
    }
    return result;
}

module.exports = { parseOnboardingPorts };
