"""Two bounded cooperative tasks; no threads or hard real-time guarantees."""
import asyncio

async def worker(name, interval, count):
    for index in range(1, count + 1):
        print(name, index)
        await asyncio.sleep_ms(interval)

async def main():
    await asyncio.gather(worker("fast", 100, 5), worker("slow", 250, 3))
    print("Tasks complete")

if __name__ == "__main__":
    asyncio.run(main())
