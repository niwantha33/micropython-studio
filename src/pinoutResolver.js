'use strict';

// Chip/firmware identity does not identify an ESP development carrier.
function chipFamily(value) {
    const s=String(value||'').toLowerCase().trim();
    if(/\besp32[\s_-]*c3\b/.test(s))return 'esp32_c3';
    if(/\besp32[\s_-]*s3\b/.test(s))return 'esp32_s3';
    if(/\besp32[\s_-]*s2\b/.test(s))return 'esp32_s2';
    if(/\besp32[\s_-]*(?:c|s|h|p)\d+\b/.test(s))return 'unsupported';
    if(/\besp8266\b/.test(s))return 'esp8266';
    if(/\besp32\b/.test(s))return 'esp32';
    if(/\brp2350\b|\bpico[\s_-]*2\b/.test(s))return 'rp2350';
    if(/\brp2040\b|\bpico\b/.test(s))return 'rp2040';
    if(/\bstm32/.test(s))return 'stm32_f4';
    if(/\bsamd51/.test(s))return 'samd51';
    if(/\bsamd21/.test(s))return 'samd21';
    if(/\bnrf52840/.test(s))return 'nrf52840';
    if(/\bmimxrt1010/.test(s))return 'mimxrt1010';
    return null;
}
function known(data,key){return Boolean(key&&Object.hasOwn(data||{},key));}
function verifiedReference(data,key){
    return known(data,key)&&data[key].verified===true&&
        ['pico40','j1j3'].includes(data[key].header_scheme)&&
        typeof data[key].source==='string'&&data[key].source.startsWith('https://')&&
        Array.isArray(data[key].left)&&Array.isArray(data[key].right)&&
        data[key].left.length>0&&data[key].left.length===data[key].right.length;
}
function resolvePinoutKey(platform,mcuFromCfg,machineStr,data){
    const machine=String(machineStr||'').trim();
    // Only exact firmware-reported Raspberry Pi board names may suggest a
    // physical layout; generic RP2040/RP2350 must not imply a Pico carrier.
    const pico=/^Raspberry Pi Pico( 2)?( W)? with (RP2040|RP2350)\b/i.exec(machine);
    if(pico&&Boolean(pico[1])===(pico[3].toUpperCase()==='RP2350')){
        const key=(pico[1]?'rp2350':'rp2')+(pico[2]?'_w':'');
        if(verifiedReference(data,key))return key;
    }
    const actual=chipFamily(machine);
    const cfg=String(mcuFromCfg||'').toLowerCase().trim();
    const family=actual||chipFamily(cfg)||chipFamily(platform);
    // Never let configuration override a conflicting runtime chip.
    if(['rp2040','rp2350','unsupported'].includes(family))return null;
    if(known(data,family)&&!data[family].verified)return family;
    return null;
}
function canSelectReference(data,key,machine,platform){
    if(!verifiedReference(data,key))return false;
    const actual=chipFamily(machine);
    // Generic esp32 sys.platform is not evidence against S3/C3.
    if(actual&&actual!=='unsupported'&&actual!==data[key].family)return false;
    if(actual==='unsupported')return false;
    const sys=String(platform||'').toLowerCase();
    if(!actual&&sys==='rp2'&&!['rp2040','rp2350'].includes(data[key].family))return false;
    if(!actual&&sys==='esp32'&&!data[key].family.startsWith('esp32'))return false;
    return true;
}
function headerPins(data,key,side){
    if(!verifiedReference(data,key)||!['left','right'].includes(side))return [];
    const board=data[key];
    return board[side].map((label,i)=>{
        const match=/^(?:GP(\d+)(?:_A[012])?|IO(\d+)|(?:TX|RX)\/IO(\d+))$/.exec(label);
        const gpio=match?Number(match[1]??match[2]??match[3]):null;
        const number=board.header_scheme==='pico40'?(side==='left'?i+1:40-i):i+1;
        const position=board.header_scheme==='pico40'?String(number):(side==='left'?'J1-':'J3-')+number;
        return {label,gpio,position,caution:gpio===null?'':board.cautions?.[String(gpio)]||''};
    });
}
module.exports={resolvePinoutKey,chipFamily,verifiedReference,canSelectReference,headerPins};
