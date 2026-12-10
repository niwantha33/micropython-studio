"""Serial output: works on ordinary MicroPython firmware."""

def main():
    import sys
    from time import sleep
    print("Runtime:", sys.implementation.name)
    for count in range(1, 6):
        print("Hello", count)
        sleep(0.2)

if __name__ == "__main__":
    main()
