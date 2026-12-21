"""Loopback-only serial transport for Studio's owned simulator console."""
import socket
from serial import SerialException
from serial.urlhandler.protocol_socket import Serial as SocketSerial

SIMULATOR_PORT = "tcp:127.0.0.1:4444"


class SimulatorSerial(SocketSerial):
    """PySerial socket transport with byte-counted reads for the daemon RX loop."""

    def __init__(self):
        super().__init__(port=None)
        self.port = "socket://127.0.0.1:4444"

    @property
    def in_waiting(self):
        if not self.is_open or self._socket is None:
            raise SerialException("Simulator console is closed")
        try:
            data = self._socket.recv(65536, socket.MSG_PEEK)
        except BlockingIOError:
            return 0
        except OSError as error:
            raise SerialException("Simulator console disconnected") from error
        if not data:
            raise SerialException("Simulator console disconnected")
        return len(data)
