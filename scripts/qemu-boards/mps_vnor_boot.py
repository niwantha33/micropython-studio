# Frozen startup code, executed on each MicroPython soft reset.
import sys
import time

from mps_vnor import mount

for _attempt in range(3):
    try:
        mount()
        break
    except Exception as error:  # keep REPL usable; make the cause visible
        print("MPS_VNOR_MOUNT_FAILED", _attempt, repr(error))
        sys.print_exception(error)
        time.sleep_ms(250)
