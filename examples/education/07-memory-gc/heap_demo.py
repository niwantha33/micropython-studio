"""Explicit GC exercise on an idle board; not a leak detector."""

def main():
    import gc
    print("Allocated before:", gc.mem_alloc())
    blocks = [bytearray(64) for _ in range(8)]
    print("Allocated with buffers:", gc.mem_alloc())
    del blocks
    gc.collect()
    print("Allocated after GC:", gc.mem_alloc())
    print("Free after GC:", gc.mem_free())

if __name__ == "__main__":
    main()
