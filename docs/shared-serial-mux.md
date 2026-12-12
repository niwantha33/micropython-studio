# Experimental ESP32 shared COM transport

C3 native USB Serial/JTAG and classic ESP32 UART0 are supported by the same
wire-v1 host manager. Existing separate-port workflows remain default.
This is not a release-ready transport. The firmware must be the dedicated
shared serial debugger candidate, not the old UART1 C3 image.

One exclusive physical serial owner; two logical byte streams: channel 1
REPL/raw paste/files, channel 2 ordered v5 debugger/RTA. Channel 3 is reserved.
Activation requires confirmed idle friendly REPL, no existing terminal or
debug process, no active user code, no reset. Send empty line, check prompt,
arm with fresh nonce, wait for native marker, HELLO echo, then heartbeat.
Every frame has exact channel sequence, CRC, length and escaping. Any
unframed output, short write, corrupt/gapped frame, queue overflow or
missing heartbeat invalidates the session. No automatic raw reconnection.
CLOSE is acknowledged before physical close where possible; board still
requires a hardware reset. Host receipt of control echo is not a full
data completion fence. Explicit flow-control credits remain outstanding.

The manager can be injected as serial-like REPL/debug endpoints into the
daemon and bridge. No second physical COM handle may be opened. Do not
allow ordinary suspend/port handoff, mpremote external transfers, soft
reset or separate debug adapter attach while a mux session is active.
The opt-in daemon mode is a backend integration, not yet exposed in the GUI.
