"""Guest LittleFS block driver for Studio's UART1 NOR peripheral."""
import machine
import sys
import struct
import time
import vfs

_BLOCK = 4096
_COUNT = 1024
_disk = None


class _ArmUart:
    # CMSDK APB UART1, as mapped by all three QEMU MPS2 models.
    _base = 0x40005000

    def __init__(self):
        machine.mem32[self._base + 16] = 16
        machine.mem32[self._base + 8] = 3

    def _wait(self, mask, expected):
        start = time.ticks_ms()
        while bool(machine.mem32[self._base + 4] & mask) != expected:
            if time.ticks_diff(time.ticks_ms(), start) > 10000:
                raise OSError(110)

    def write(self, data):
        for b in data:
            self._wait(1, False)
            machine.mem32[self._base] = b
        return len(data)

    def readinto(self, data):
        for i in range(len(data)):
            self._wait(2, True)
            data[i] = machine.mem32[self._base] & 255
        return len(data)


class Nor:
    def __init__(self):
        if sys.platform == "esp32":
            self.uart = machine.UART(1, baudrate=115200, tx=17, rx=18,
                                     timeout=10000, timeout_char=1000, rxbuf=8192)
        else:
            self.uart = _ArmUart()

    def _request(self, op, block=0, offset=0, length=0, payload=None, response=None):
        header = struct.pack("<4sBBBBIII", b"MPS1", op, 0, 0, 0, block, offset, length)
        if self.uart.write(header) != len(header):
            raise OSError(5)
        if payload is not None and self.uart.write(payload) != len(payload):
            raise OSError(5)
        status = bytearray(1)
        if self.uart.readinto(status) != 1 or status[0]:
            raise OSError(5)
        if response is not None and self.uart.readinto(response) != len(response):
            raise OSError(5)

    def readblocks(self, block, buf, offset=0):
        self._request(1, block, offset, len(buf), response=buf)
        return 0

    def writeblocks(self, block, buf, offset=None):
        if offset is None:
            if len(buf) != _BLOCK:
                raise OSError(22)
            self.ioctl(6, block)
            offset = 0
        self._request(2, block, offset, len(buf), payload=buf)
        return 0

    def ioctl(self, op, arg):
        if op in (1, 2):
            return 0
        if op == 3:
            self._request(4)
            return 0
        if op == 4:
            return _COUNT
        if op == 5:
            return _BLOCK
        if op == 6:
            self._request(3, arg, 0, _BLOCK)
            return 0

    def blank(self):
        result = bytearray(1)
        self._request(5, response=result)
        return result[0] == 1

    def uid(self):
        result = bytearray(16)
        self._request(6, response=result)
        return bytes(result)


def uid():
    if _disk is None:
        raise OSError(5)
    return _disk.uid()


def mount():
    global _disk
    if _disk is not None:
        return
    disk = Nor()
    # Never format on a failed mount unless the entire disk is erased.
    if disk.blank():
        vfs.VfsLfs2.mkfs(disk, readsize=256, progsize=256)
    # Cortex-M QEMU has no wall-clock RTC; do not persist invented timestamps.
    vfs.mount(vfs.VfsLfs2(disk, readsize=256, progsize=256,
                         mtime=sys.platform != "qemu"), "/")
    _disk = disk
    if "/lib" not in sys.path:
        sys.path.append("/lib")
