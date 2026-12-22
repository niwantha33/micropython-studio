'use strict';

// Representative illustrations. Pin positions are decorative, not a pinout.
const BOARDS = Object.freeze({
    rp2040: { name: 'Raspberry Pi Pico', family: 'pico', chip: 'RP2040', color: '#176b50' },
    rp2350: { name: 'Raspberry Pi Pico 2', family: 'pico', chip: 'RP2350', color: '#176b50' },
    esp32: { name: 'ESP32', family: 'esp', chip: 'ESP32', color: '#263344' },
    esp32s3: { name: 'ESP32-S3', family: 'esp', chip: 'ESP32-S3', color: '#263344' },
    esp32c3: { name: 'ESP32-C3', family: 'esp', chip: 'ESP32-C3', color: '#263344' },
    esp32c6: { name: 'ESP32-C6', family: 'esp', chip: 'ESP32-C6', color: '#263344' },
    'mps2-an385': { name: 'Cortex-M3', family: 'arm', chip: 'Cortex-M3', color: '#165d52' },
    'mps2-an386': { name: 'Cortex-M4', family: 'arm', chip: 'Cortex-M4', color: '#165d52' },
    'mps2-an500': { name: 'Cortex-M7', family: 'arm', chip: 'Cortex-M7', color: '#165d52' }
});

function pins(x, y, count, spacing) {
    return Array.from({ length: count }, (_, i) =>
        `<circle cx="${x + i * spacing}" cy="${y}" r="6.4" fill="url(#gold)"/><circle cx="${x + i * spacing}" cy="${y}" r="3.1" fill="#18221f"/>`).join('');
}
function chip(x, y, size, label) {
    let legs = '';
    for (let i = 0; i < 12; i++) {
        const p = 7 + i * (size - 14) / 11;
        legs += `<path d="M${x+p} ${y-5}v7 M${x+p} ${y+size-2}v7 M${x-5} ${y+p}h7 M${x+size-2} ${y+p}h7" stroke="#a9b1ad" stroke-width="2.6"/>`;
    }
    return legs + `<rect x="${x}" y="${y}" width="${size}" height="${size}" rx="3" fill="url(#silicon)" stroke="#78837d"/><circle cx="${x+8}" cy="${y+8}" r="2" fill="#7b8581"/><text x="${x+size/2}" y="${y+size/2+4}" text-anchor="middle" fill="#c1cbc5" font-size="11" font-weight="700">${label}</text>`;
}
function usb(x, y) {
    return `<g transform="translate(${x} ${y})"><rect width="57" height="76" rx="6" fill="url(#metal)" stroke="#68736e"/><rect x="2" y="13" width="9" height="50" rx="3" fill="#252c2b"/><path d="M16 7h32v62H16z" fill="none" stroke="#78827e" stroke-width="2"/><path d="M21 10h19" stroke="#e0e5e0" stroke-width="2"/></g>`;
}
function renderBoard(id) {
    if (!Object.hasOwn(BOARDS, id)) throw new Error('Unknown simulator board.');
    const board = BOARDS[id];
    const pico = board.family === 'pico';
    const top = pico ? 91 : 67, bottom = pico ? 309 : 333;
    let traces = '';
    for (let i = 0; i < 19; i++) {
        const x = 95 + i * 23;
        const end = 238 + i * 5;
        traces += `<path d="M${x} ${top+11}v${15+i%4*5}l${end-x} 32v22 M${x} ${bottom-11}v-${14+i%3*5}l${end-x} -30v-18"/>`;
    }
    const details = pico
        ? `${chip(273, 151, 88, board.chip)}
           <rect x="389" y="161" width="48" height="37" rx="3" fill="url(#silicon)" stroke="#89968e"/>
           <text x="413" y="184" text-anchor="middle" fill="#bbc6be" font-size="8">FLASH</text>
           <rect x="173" y="157" width="34" height="22" rx="3" fill="#a9a89a" stroke="#535d53"/>
           <rect x="179" y="161" width="22" height="14" rx="3" fill="#d4d2bb"/>
           <text x="190" y="194" text-anchor="middle" font-size="10" fill="#d9ede0">BOOT</text>`
        : board.family === 'esp'
            ? `<rect x="259" y="111" width="226" height="178" rx="5" fill="url(#metal)" stroke="#78857d"/>
               <path d="M273 127h197v146H273z" fill="none" stroke="#89958e"/>
               <text x="370" y="193" text-anchor="middle" fill="#36433c" font-size="19" font-weight="700">${board.chip}</text>
               <text x="370" y="212" text-anchor="middle" fill="#46544b" font-size="10">RADIO MODULE</text>
               <path d="M495 129v139h12v-122h12v122h12v-139" stroke="#d0ae65" stroke-width="5" fill="none"/>`
            : `${chip(264, 141, 112, board.chip)}
               <rect x="407" y="147" width="78" height="96" rx="5" fill="url(#silicon)" stroke="#78837d"/>
               <text x="446" y="191" text-anchor="middle" fill="#c1cbc5" font-size="11">FPGA</text>
               <circle cx="514" cy="174" r="8" fill="#374e42" stroke="#97ad9e"/>
               <text x="514" y="195" text-anchor="middle" fill="#d9ede0" font-size="9">LED0</text>`;
    return `<svg class="board-art" viewBox="0 0 620 400" role="img" aria-label="${board.name} board illustration" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="gold" x2="1" y2="1"><stop stop-color="#f4d78b"/><stop offset=".5" stop-color="#b48b40"/><stop offset="1" stop-color="#eed18a"/></linearGradient>
        <linearGradient id="metal" x2="1" y2="1"><stop stop-color="#d0d8d2"/><stop offset=".48" stop-color="#8c9991"/><stop offset="1" stop-color="#b6c0b7"/></linearGradient>
        <linearGradient id="silicon" x2="1" y2="1"><stop stop-color="#414b46"/><stop offset="1" stop-color="#171f1b"/></linearGradient>
      </defs>
      <rect x="62" y="54" width="522" height="306" rx="22" fill="#000" opacity=".28" transform="translate(0 9)"/>
      <rect x="62" y="46" width="522" height="306" rx="22" fill="${board.color}" stroke="#60947a" stroke-width="2"/>
      <rect x="70" y="54" width="506" height="290" rx="16" fill="none" stroke="#c3d9c0" stroke-opacity=".3"/>
      <g fill="none" stroke="#b0c681" stroke-opacity=".25" stroke-width="1.5">${traces}</g>
      <g fill="#18221f" stroke="url(#gold)" stroke-width="4">
        <circle cx="78" cy="62" r="7"/><circle cx="568" cy="62" r="7"/>
        <circle cx="78" cy="336" r="7"/><circle cx="568" cy="336" r="7"/>
      </g>
      ${pins(99, top, 20, 24)}${pins(99, bottom, 20, 24)}
      ${usb(48, 160)}${details}
      <g fill="#d2e7d5" font-family="system-ui,sans-serif">
        <text x="98" y="128" font-size="12" font-weight="700">${board.name}</text>
        <text x="98" y="279" font-size="9" letter-spacing="2">MICROPYTHON STUDIO</text>
      </g>
    </svg>`;
}
module.exports = { BOARDS, renderBoard };
