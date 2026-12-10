"""Optional wireless scan on a board you own; no credentials or connection."""

def main():
    import network
    wlan = network.WLAN(network.STA_IF)
    was_active = wlan.active()
    try:
        if not was_active:
            wlan.active(True)
        print("Networks found:", len(wlan.scan()))
    finally:
        if not was_active:
            wlan.active(False)

if __name__ == "__main__":
    main()
