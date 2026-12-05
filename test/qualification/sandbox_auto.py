"""Fail-closed plug-and-test policy. No serial I/O; USB enumeration only."""
from dataclasses import dataclass
from typing import Optional

from sandbox_core import PROFILES, GROUPS, selected_port, validate_ports


def interface_key(port):
    """Match a known USB interface, never a COM number or VID/PID alone.

    Location may include the USB interface number on Windows. A new USB
    socket or firmware identity intentionally requires re-enrolment.
    """
    if not port.serial_number or port.vid is None or port.pid is None:
        raise ValueError("Auto mode requires a stable USB serial number")
    interface = getattr(port, "interface", None) or ""
    location = getattr(port, "location", None) or ""
    return (port.vid, port.pid, port.serial_number, location, interface)


@dataclass(frozen=True)
class Enrollment:
    profile: str
    repl: tuple
    debug: Optional[tuple] = None

    @classmethod
    def create(cls, profile, repl_port, debug_port, ports):
        validate_ports(profile, repl_port, debug_port, ports)
        repl = interface_key(selected_port(repl_port, ports))
        debug = interface_key(selected_port(debug_port, ports)) if debug_port else None
        if debug == repl:
            raise ValueError("USB metadata cannot distinguish REPL and debugger; use manual mode")
        for key in (repl, debug):
            if key and sum(match(p, key) for p in ports) != 1:
                raise ValueError("Ambiguous USB identity; auto mode refused")
        return cls(profile, repl, debug)

    def resolve(self, ports):
        """Only return an exact, unambiguous enrolled board and interface pair."""
        matches = [p for p in ports if match(p, self.repl)]
        if len(matches) != 1:
            return None
        if self.debug:
            debug = [p for p in ports if match(p, self.debug)]
            if len(debug) != 1 or debug[0].device == matches[0].device:
                return None
            return matches[0].device, debug[0].device
        # Do not infer a new debug interface if firmware exposes additional ports.
        return matches[0].device, ""


def match(port, key):
    try:
        return interface_key(port) == key
    except ValueError:
        return False


class PlugTrigger:
    """One trigger per stable insertion. Ignore enumeration while a run owns the board."""
    def __init__(self, enrollment, stable_polls=3):
        if stable_polls < 2:
            raise ValueError("Require at least two stable observations")
        self.enrollment = enrollment
        self.stable_polls = stable_polls
        self.previous = None
        self.present_count = 0
        self.absent_count = 0
        self.latched = False

    def observe(self, ports, busy=False):
        if busy:
            return None
        current = self.enrollment.resolve(ports)
        if current is None:
            self.previous = None
            self.present_count = 0
            # A partial/ambiguous interface is not an unplug. Require all
            # enrolled physical USB interfaces to be absent before rearming.
            present = any(match(p, self.enrollment.repl) or
                          (self.enrollment.debug and match(p, self.enrollment.debug))
                          for p in ports)
            self.absent_count = 0 if present else self.absent_count + 1
            if self.absent_count >= self.stable_polls:
                self.latched = False
            return None
        self.absent_count = 0
        self.present_count = self.present_count + 1 if current == self.previous else 1
        self.previous = current
        if not self.latched and self.present_count >= self.stable_polls:
            self.latched = True
            return current
        return None


def full_plan(profile, debug_port):
    """All applicable groups; unavailable debugger is BLOCKED, not silently skipped."""
    wireless = PROFILES[profile][1]
    groups = []
    blocked = {}
    not_applicable = {}
    for group, _ in GROUPS:
        if group in ("wifi", "remote") and not wireless:
            not_applicable[group] = "Selected board has no Wi-Fi hardware"
        elif group == "debug" and not debug_port:
            blocked[group] = "A confirmed debugger CDC interface and compatible firmware are required"
        else:
            groups.append(group)
    return groups, blocked, not_applicable
