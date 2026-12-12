"""MPS shared serial wire v1. No serial port ownership or activation side effects.

Transport-independent framing for ESP32-C3 USB Serial/JTAG and ESP32 UART0.
Escape all control bytes, DEL, and delimiters so no framed data becomes
a physical Ctrl-C, Ctrl-D, XON or XOFF. Maximum encoded frame is 242 bytes.
"""
VERSION = 1
MAX_PAYLOAD = 112
FLAG = 0x7e
ESC = 0x7d
CHANNEL_CONTROL = 0
CHANNEL_REPL = 1
CHANNEL_DEBUG = 2
CHANNEL_RTA = 3


def crc16(data):
    crc = 0xffff
    for byte in data:
        crc ^= byte << 8
        for _ in range(8):
            crc = ((crc << 1) ^ (0x1021 if crc & 0x8000 else 0)) & 0xffff
    return crc


def reserved(byte):
    return byte < 32 or byte in (0x7d, 0x7e, 0x7f)


def encode(channel, sequence, payload):
    if not 0 <= channel <= 3 or not 0 <= sequence <= 65535 or len(payload) > MAX_PAYLOAD:
        raise ValueError("invalid mux frame")
    raw = bytearray((VERSION, channel, sequence & 255, sequence >> 8, len(payload), 0))
    raw.extend(payload)
    checksum = crc16(raw)
    raw.extend((checksum & 255, checksum >> 8))
    wire = bytearray((FLAG,))
    for byte in raw:
        if reserved(byte):
            wire.extend((ESC, byte ^ 0x20))
        else:
            wire.append(byte)
    wire.append(FLAG)
    return bytes(wire)


class Decoder:
    def __init__(self):
        self.active = False
        self.escaped = False
        self.raw = bytearray()
        self.errors = 0

    def _reject(self):
        self.errors += 1
        self.active = False
        self.escaped = False
        self.raw = bytearray()

    def _decode(self):
        raw = self.raw
        if (self.escaped or len(raw) < 8 or raw[0] != VERSION or raw[1] > 3
                or raw[5] != 0 or raw[4] > MAX_PAYLOAD or len(raw) != 8 + raw[4]
                or crc16(raw[:-2]) != (raw[-2] | raw[-1] << 8)):
            self.errors += 1
            return None
        return (raw[1], raw[2] | raw[3] << 8, bytes(raw[6:-2]))

    def feed(self, data):
        frames = []
        for byte in data:
            if byte == FLAG:
                if self.active and (self.raw or self.escaped):
                    frame = self._decode()
                    if frame is not None:
                        frames.append(frame)
                self.active = True
                self.escaped = False
                self.raw = bytearray()
            elif self.active:
                if self.escaped:
                    byte ^= 0x20
                    self.escaped = False
                    if not reserved(byte):
                        self._reject()
                        continue
                elif byte == ESC:
                    self.escaped = True
                    continue
                elif reserved(byte):
                    self._reject()
                    continue
                if len(self.raw) >= MAX_PAYLOAD + 8:
                    self._reject()
                else:
                    self.raw.append(byte)
        return frames
