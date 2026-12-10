"""Cooperative periodic scheduling with wrap-safe MicroPython ticks."""

def main():
    from time import ticks_ms, ticks_add, ticks_diff, sleep_ms
    period = 100
    deadline = ticks_add(ticks_ms(), period)
    for count in range(1, 6):
        remaining = ticks_diff(deadline, ticks_ms())
        if remaining > 0:
            sleep_ms(remaining)
        lateness = ticks_diff(ticks_ms(), deadline)
        print("Tick", count, "lateness_ms", lateness)
        deadline = ticks_add(deadline, period)

if __name__ == "__main__":
    main()
