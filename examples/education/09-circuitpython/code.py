"""CircuitPython serial-console example; no GPIO assumptions."""
import time

def main():
    for index in range(1, 6):
        print("CircuitPython", index)
        time.sleep(0.2)

if __name__ == "__main__":
    main()
