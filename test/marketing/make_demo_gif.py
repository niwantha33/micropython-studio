#!/usr/bin/env python3
"""Convert a reviewed local screen recording into a compact demo GIF."""
import argparse
import math
import shutil
import subprocess
import tempfile
from pathlib import Path

MAX_BYTES = 4 * 1024 * 1024


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--start", type=float, default=0)
    parser.add_argument("--duration", type=float, default=8)
    parser.add_argument("--width", type=int, default=800)
    parser.add_argument("--fps", type=int, default=8)
    args = parser.parse_args()

    source = args.input.resolve()
    target = args.output.resolve()
    if not source.is_file() or source.suffix.lower() not in {".mp4", ".mkv", ".mov", ".webm"}:
        parser.error("input must be an existing local MP4, MKV, MOV or WebM recording")
    if target.suffix.lower() != ".gif" or target.exists() or not target.parent.is_dir():
        parser.error("output must be a new GIF in an existing directory")
    if not math.isfinite(args.start) or args.start < 0:
        parser.error("start must be finite and non-negative")
    if not math.isfinite(args.duration) or not 0 < args.duration <= 20:
        parser.error("duration must be greater than 0 and at most 20 seconds")
    if not 320 <= args.width <= 1280 or not 2 <= args.fps <= 15:
        parser.error("width must be 320–1280 and fps must be 2–15")
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        parser.error("FFmpeg was not found on PATH")

    filters = (
        f"[0:v]fps={args.fps},scale={args.width}:-2:flags=lanczos,"
        "split[a][b];[a]palettegen=stats_mode=diff[p];"
        "[b][p]paletteuse=dither=bayer:bayer_scale=3"
    )
    try:
        with tempfile.TemporaryDirectory(prefix="mps-demo-") as tmp:
            staged = Path(tmp) / "demo.gif"
            subprocess.run([
                ffmpeg, "-v", "error", "-nostdin",
                "-protocol_whitelist", "file,pipe",
                "-ss", str(args.start), "-i", str(source),
                "-t", str(args.duration), "-filter_complex_threads", "1",
                "-filter_complex", filters, "-an", "-map_metadata", "-1",
                "-loop", "0", str(staged),
            ], check=True, timeout=180)
            size = staged.stat().st_size
            with staged.open("rb") as image:
                if image.read(6) not in (b"GIF87a", b"GIF89a"):
                    parser.exit(1, "FFmpeg did not produce a valid GIF header.\n")
            if size > MAX_BYTES:
                parser.exit(1, "GIF exceeds 4 MiB; lower width, fps or duration.\n")
            # Exclusive creation also prevents a race from overwriting a file.
            with staged.open("rb") as src, target.open("xb") as dst:
                try:
                    shutil.copyfileobj(src, dst)
                except OSError:
                    dst.close()
                    target.unlink(missing_ok=True)
                    raise
    except (OSError, subprocess.SubprocessError) as exc:
        parser.exit(1, f"Conversion failed: {exc}\n")
    print(f"Created {target} ({size:,} bytes). Review every frame before publishing.")


if __name__ == "__main__":
    main()
