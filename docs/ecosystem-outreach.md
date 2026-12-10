# MKT-08 — Ecosystem documentation and community outreach

Reviewed 2026-12-10. MicroPython Studio is an independent MIT-licensed VS Code extension, not an official Raspberry Pi, MicroPython, Espressif or Adafruit product. No third-party endorsement is claimed.

## Outreach tracker

| Target | Suitable route | Status |
|---|---|---|
| [Awesome MicroPython](https://github.com/mcauser/awesome-micropython) | IDEs section; contribution guide explicitly accepts an issue or one-link PR | No matching listing or issue/PR found in the checked repository search; attempted issue creation blocked by GitHub integration HTTP 403. Owner submission pending. |
| [Raspberry Pi documentation](https://github.com/raspberrypi/documentation) | Ask maintainers whether a neutral alternative-tool link fits their MicroPython documentation | Proposal prepared; no submission or endorsement |
| [Awesome CircuitPython](https://github.com/adafruit/awesome-circuitpython) | Frameworks section; accepts fork-based PRs | Pending current-release CircuitPython device evidence and owner fork |
| [MicroPython Discussions](https://github.com/orgs/micropython/discussions) | Update existing Show and tell thread when there is a substantive release and fresh evidence | Existing v2.7.0 announcement surfaced in public search; verify its thread before commenting; do not create a duplicate |
| [Raspberry Pi forum](https://forums.raspberrypi.com/viewtopic.php?t=397836) | Existing debugger thread; respond to relevant feedback or post a substantive release update | Existing thread found; no duplicate post |
| [Python on Microcontrollers newsletter](https://www.adafruitdaily.com/) | Follow the newsletter contribution route for a genuinely new release or tutorial | Deferred until release evidence is ready |

## First submission: Awesome MicroPython

Read [contributing.md](https://github.com/mcauser/awesome-micropython/blob/master/contributing.md) and recheck existing issues and PRs before submission. The list uses a short project link and sentence-case description. Place a single entry in IDEs according to maintainer ordering.

Title: Suggestion: MicroPython Studio (VS Code IDE)

Proposed issue text:

> Would you consider adding MicroPython Studio to the IDEs section? I maintain the project and would appreciate your review.
>
> * [MicroPython Studio](https://github.com/niwantha33/micropython-studio) - VS Code extension for MicroPython projects, serial REPL, device file management and live debugging on compatible firmware.
>
> The extension is MIT-licensed. Ordinary USB REPL and file workflows do not require special debugger firmware. Live debugging has board-specific requirements documented in the repository. Thanks for maintaining this list.

[Open the upstream issue form](https://github.com/mcauser/awesome-micropython/issues/new). Submit one issue or one PR, not both. Do not solicit artificial votes or repeatedly bump the request.

## Raspberry Pi documentation proposal (owner review)

Read the [documentation contribution policy](https://github.com/raspberrypi/documentation/blob/master/CONTRIBUTING.md). Raspberry Pi's MicroPython documentation links to its Python SDK guide. Ask whether a neutral alternative-tool reference is in scope; do not attempt to replace MicroPico or claim equivalence to official integration.

Title: Optional VS Code MicroPython development tool reference

> I maintain MicroPython Studio, an independent MIT-licensed VS Code extension for embedded Python. Would an optional reference to third-party tools be appropriate in the MicroPython documentation?
>
> Studio supports ordinary USB REPL, project and file workflows on compatible Pico boards. Separate debugger-enabled firmware is required for the advanced live debugging workflow; the existing Pico 2 W demonstration is linked below.
>
> [Project and instructions](https://github.com/niwantha33/micropython-studio) · [Hardware demonstration](https://www.youtube.com/watch?v=or_aG-Rhnb8)
>
> I would be happy to provide a narrowly scoped documentation patch and reproducible release evidence if it is useful. I understand that inclusion is a maintainer decision.

## Awesome CircuitPython proposal (after qualification)

Follow the contribution section of the [upstream README](https://github.com/adafruit/awesome-circuitpython/blob/main/README.md). Prepare a single entry in Frameworks after the current released extension's CIRCUITPY and library workflows are physically tested.

* [MicroPython Studio](https://github.com/niwantha33/micropython-studio) - VS Code extension with CircuitPython project, device-file and library management workflows.

Do not imply the MicroPython native debugger works with CircuitPython.

## Evidence pack

- [Source, MIT license and feature documentation](https://github.com/niwantha33/micropython-studio)
- [Marketplace listing](https://marketplace.visualstudio.com/items?itemName=niwantha33.micropython-studio)
- [Getting started](https://niwantha33.github.io/micropython-studio/getting-started.html)
- [Firmware status](https://niwantha33.github.io/micropython-studio/board-support.html)
- [Real Pico 2 W debugger video](https://www.youtube.com/watch?v=or_aG-Rhnb8)
- Board tutorial hub: link only after MKT-07 is merged and deployed.
- Current-release acceptance report: add exact version, commit, board, firmware, OS and physical test results before claiming qualification beyond the existing evidence.

## Acceptance and follow-up

Record the actual issue/PR URL, submission date, maintainer decision, and published documentation URL when available. Check for duplicate submissions first. Respect declines, contributor policies and review timelines. Do not use official logos, endorsement wording, or unverified hardware claims. Track referral traffic and installs separately; no guaranteed adoption or inclusion.

MKT-08 preparation is complete when the owner has reviewed this package. Actual upstream inclusion remains open until maintainers accept a submission and the listing appears.
