"""Deterministic call stack and local variables for a debugger exercise."""

def scale(value, gain):
    result = value * gain  # Set a source breakpoint here.
    return result

def process(value):
    offset = 2
    return scale(value + offset, 3)

def main():
    for value in range(3):
        output = process(value)
        print("Output", output)

if __name__ == "__main__":
    main()
