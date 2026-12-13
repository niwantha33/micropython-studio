'use strict';
const assert=require('assert');
const fs=require('fs');
const path=require('path');
const {resolvePinoutKey,canSelectReference,headerPins,verifiedReference}=require('../src/pinoutResolver');
const data=require('../resource/pinouts/pinouts.json');
suite('Board-specific pinout safety',()=>{
    test('actual chip overrides conflicting configured carrier',()=>{
        assert.strictEqual(resolvePinoutKey('esp32','esp32_s2','Generic ESP32S3 module with ESP32-S3',data),'esp32_s3');
        assert.strictEqual(resolvePinoutKey('esp32','esp32_s3','ESP32-C3-MINI-1',data),'esp32_c3');
        assert.strictEqual(resolvePinoutKey('esp32','esp32','Generic ESP32S2',data),'esp32_s2');
        assert.strictEqual(resolvePinoutKey('esp32','esp32_c3_devkitm1','ESP32-C6',data),null);
    });
    test('only exact firmware Pico names suggest a Pico layout',()=>{
        assert.strictEqual(resolvePinoutKey('rp2','rp2','Raspberry Pi Pico 2 W with RP2350',data),'rp2350_w');
        assert.strictEqual(resolvePinoutKey('rp2','rp2350','Raspberry Pi Pico W with RP2040',data),'rp2_w');
        assert.strictEqual(resolvePinoutKey('rp2','rp2','Generic RP2040 board',data),null);
        assert.strictEqual(resolvePinoutKey('rp2','rp2350','Generic RP2350 board',data),null);
        assert.strictEqual(resolvePinoutKey('rp2','rp2','',data),null);
        assert.strictEqual(resolvePinoutKey('unknown','','unknown',data),null);
    });
    test('all unverified layouts expose no pin mappings',()=>{
        for(const [key,board] of Object.entries(data)){
            if(!board.verified){
                assert.deepStrictEqual(board.left,[]);
                assert.deepStrictEqual(board.right,[]);
                assert.strictEqual(canSelectReference(data,key,'',''),false);
                assert.deepStrictEqual(headerPins(data,key,'left'),[]);
            }
        }
        assert.ok(data.esp32_c3.note.includes('unverified'));
    });
    test('Pico 40 pin numbering including AGND and ADC channels is exact',()=>{
        const left=['GP0','GP1','GND','GP2','GP3','GP4','GP5','GND','GP6','GP7','GP8','GP9','GND','GP10','GP11','GP12','GP13','GND','GP14','GP15'];
        const right=['VBUS','VSYS','GND','3V3_EN','3V3(OUT)','ADC_VREF','GP28_A2','AGND','GP27_A1','GP26_A0','RUN','GP22','GND','GP21','GP20','GP19','GP18','GND','GP17','GP16'];
        for(const key of ['rp2','rp2_w','rp2350','rp2350_w']){
            assert.deepStrictEqual(data[key].left,left);
            assert.deepStrictEqual(data[key].right,right);
            const pins=[...headerPins(data,key,'left'),...headerPins(data,key,'right')];
            assert.strictEqual(new Set(pins.map(x=>x.position)).size,40);
            assert.deepStrictEqual(pins.find(x=>x.position==='33'),{label:'AGND',gpio:null,position:'33',caution:''});
            assert.strictEqual(pins.find(x=>x.position==='34').gpio,28);
            assert.strictEqual(pins.filter(x=>x.gpio!==null).length,26);
        }
    });
    test('official C3 DevKitM-1 J1 and J3 are distinct from generic C3',()=>{
        const boardProfile='esp32_c3_devkitm1';
        assert.deepStrictEqual(data[boardProfile].left,['GND','3V3','3V3','IO2','IO3','GND','RST','GND','IO0','IO1','IO10','GND','5V','5V','GND']);
        assert.deepStrictEqual(data[boardProfile].right,['GND','TX/IO21','RX/IO20','GND','IO9','IO8','GND','IO7','IO6','IO5','IO4','GND','IO18','IO19','GND']);
        assert.strictEqual(headerPins(data,boardProfile,'right')[12].position,'J3-13');
        assert.strictEqual(headerPins(data,boardProfile,'right')[12].gpio,18);
        assert.strictEqual(headerPins(data,boardProfile,'right')[12].caution,'USB D-');
        assert.strictEqual(resolvePinoutKey('esp32',boardProfile,'Generic ESP32C3',data),'esp32_c3');
        assert.strictEqual(canSelectReference(data,boardProfile,'Generic ESP32C3','esp32'),true);
        assert.strictEqual(canSelectReference(data,boardProfile,'Generic ESP32S3','esp32'),false);
    });
    test('S3 DevKitC-1 both revisions expose all 44 numbered pins and correct LED caution',()=>{
        for(const key of ['esp32_s3_devkitc1_v10','esp32_s3_devkitc1_v11']){
            assert.deepStrictEqual(data[key].left,['3V3','3V3','RST','IO4','IO5','IO6','IO7','IO15','IO16','IO17','IO18','IO8','IO3','IO46','IO9','IO10','IO11','IO12','IO13','IO14','5V','GND']);
            assert.deepStrictEqual(data[key].right,['GND','TX/IO43','RX/IO44','IO1','IO2','IO42','IO41','IO40','IO39','IO38','IO37','IO36','IO35','IO0','IO45','IO48','IO47','IO21','IO20','IO19','GND','GND']);
            assert.strictEqual(data[key].cautions[key.endsWith('10')?'48':'38'],'RGB LED');
            for(const gpio of ['35','36','37'])assert.match(data[key].cautions[gpio],/flash\/PSRAM/);
            assert.strictEqual(headerPins(data,key,'right')[18].gpio,20);
            assert.strictEqual(canSelectReference(data,key,'Generic ESP32C3','esp32'),false);
        }
    });
    test('reference selection respects known chip family and rejects prototype keys',()=>{
        assert.strictEqual(canSelectReference(data,'rp2','Generic RP2350','rp2'),false);
        assert.strictEqual(canSelectReference(data,'esp32_c3_devkitm1','','rp2'),false);
        assert.strictEqual(canSelectReference(data,'rp2350','','esp32'),false);
        assert.strictEqual(canSelectReference(data,'__proto__','',''),false);
        assert.strictEqual(verifiedReference(data,'constructor'),false);
        for(const [key,board] of Object.entries(data))if(board.verified){
            assert.ok(verifiedReference(data,key));
            assert.match(board.source,/^https:\/\/(?:www\.raspberrypi\.com|docs\.espressif\.com)\//);
            const pins=[...headerPins(data,key,'left'),...headerPins(data,key,'right')].filter(x=>x.gpio!==null);
            assert.strictEqual(new Set(pins.map(x=>x.gpio)).size,pins.length);
        }
    });
    test('dashboard overlays only trusted numbered GPIO and opens official reference',()=>{
        const dashboard=fs.readFileSync(path.join(__dirname,'../src/deviceDashboard.js'),'utf8');
        assert.ok(dashboard.includes("document.querySelectorAll('.pin[data-gpio]')"));
        assert.ok(dashboard.includes('headerPins(PINOUT_DATA,pinoutKey,side)'));
        assert.ok(dashboard.includes('Select Reference'));
        assert.ok(dashboard.includes('openPinoutSource'));
        assert.ok(!dashboard.includes('metrics.pinoutKey || metrics.platform'));
        assert.ok(dashboard.includes('redactDevicePort(currentDevicePort)'));
    });
});
