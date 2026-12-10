"""Named onboard LED: official Raspberry Pi Pico-family firmware."""

def main():
    from machine import Pin
    from time import sleep
    led = Pin("LED", Pin.OUT)
    try:
        for count in range(1, 6):
            led.on()
            sleep(0.25)
            led.off()
            sleep(0.25)
            print("Blink", count)
    finally:
        led.off()

if __name__ == "__main__":
    main()
