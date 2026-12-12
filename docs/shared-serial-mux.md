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

## Development daemon contract

Initialize src/mpy_daemon.py with the usual port/baud JSON plus
"shared_serial": true and "confirm_idle_friendly_repl": true. The operator
must verify a dedicated idle friendly REPL first. The daemon emits connected
only after HELLO acknowledgement. Use normal run_code to start
import mpy_studio_mux_start; mpy_studio_mux_start.start()
before debugger commands. Use {"action":"mux_debug","command":{"op":"pump_info"}}
and consume {"type":"debug_event","event":{...}}. Existing run_code,
run_in_terminal and terminal_input use the logical REPL; external mpremote
handoff is explicitly refused. EOF closes the session and physical COM.
No GUI selector or file-transfer migration yet; do not open dbg_bridge.py
as a second physical process. Wire CRC/sequence correctness does not prove
firmware lossless RTA. Hardware reset required after close or fault.


## Credit revision 2

Firmware marker MPS-MUX-CREDIT2 is mandatory. Wire framing remains v1.
Only one host frame outstanding globally; device data ACK identifies
channel and sequence. Independent logical payload credits are returned
when consumed, not merely when bytes reach a serial driver. Host grants
8192 per channel (or smaller configured limit). Control precedes new
data; debugger commands have priority over REPL bulk traffic for up to
four consecutive frames when both are waiting. No fixed sleep pacing.
Timeout/credit violations fail the entire session. TX payload and ACK
counters distinguish admission from peer receipt; they do not prove
native RTA losslessness. Pair with firmware PR #29; older mux firmware
is intentionally incompatible. Physical HIL and GUI remain outstanding.


## Experimental UI and file access

Command Palette: **MicroPython: Connect Shared Serial Debugger (Experimental)**.
Select the physical COM port in the project first; flash the matching
credit-revision-2 candidate separately. Confirm idle friendly REPL and no
other serial owner. Studio starts the frozen pump, opens Shell, then attaches
native DAP and the RTA detail panel using the same daemon. No second bridge
process. Existing dual-port workflow remains unchanged.

Device Files reads and verified staged uploads use the logical REPL; binary
and text files up to 8 KiB each. Replaced files retain a sibling .mps-*.bak
copy. An uncertain save is not retried automatically. Folder/project uploads
use the same bounded per-file path. Whole-device download and external
mpremote handoff are not migrated. Files must be transferred while VM idle.

Normal raw operations recover to a confirmed friendly prompt before success.
A failed recovery invalidates the session. Debug detach closes the shared
session (including Shell); reset the physical board and use Confirm Shared
Serial Hardware Reset before reconnecting. The reset guard is in-memory for
this Studio window, not a cross-process firmware recovery mechanism.
Automatic return to unframed REPL after a failed session is deliberately not
implemented: the firmware latches closed and a host cannot prove there are
no stale wire bytes. No automatic reset. Physical qualification and a
negotiated safe raw fallback remain release gates.
