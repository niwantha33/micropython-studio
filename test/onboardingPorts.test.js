'use strict';

const assert = require('assert');
const { parseOnboardingPorts } = require('../src/onboardingPorts');

suite('Onboarding serial enumeration', () => {
    test('dual CDC ports with identical IDs remain separate and do not claim board identity', () => {
        const ports = parseOnboardingPorts('COM5 A 2E8A:0005 Pico\r\nCOM13 A 2e8a:0005 Pico');
        assert.deepStrictEqual(ports.map(p => p.port), ['COM5', 'COM13']);
        assert.ok(ports.every(p => p.description === 'Raspberry Pi USB'));
        assert.ok(ports.every(p => p.vidpid === '2e8a:0005'));
    });
    test('ignores diagnostic lines and duplicates; accepts Unix devices', () => {
        const ports = parseOnboardingPorts('No device found\ncom3 None 10c4:ea60\nCOM3 None 10c4:ea60\n/dev/ttyACM0 None 303a:1001\n/dev/cu.usbmodem123 None unknown');
        assert.deepStrictEqual(ports.map(p => p.port), ['COM3', '/dev/ttyACM0', '/dev/cu.usbmodem123']);
        assert.strictEqual(ports[2].vidpid, '0000:0000');
    });
    test('empty output yields no candidates; no auto-selected port', () => {
        assert.deepStrictEqual(parseOnboardingPorts(''), []);
        assert.deepStrictEqual(parseOnboardingPorts(null), []);
    });
});
