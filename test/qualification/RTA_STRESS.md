# QA-04 — Extended physical RTA stress

Run only on an idle dedicated RP2 board with the native debugger firmware, a
separate matching debugger CDC interface and the normal REPL CDC interface.
Close all IDE serial/debug sessions before starting. The ordinary qualification
and HIL-015 five-call test run first and are not replaced.

Example (Pico 2 W, Windows):

```powershell
npm run qualify:hardware -- --port COM7 --board rp2350 --confirm-dedicated-board --cycles 100 --files --debug-port COM5 --debug-execution --rta-stress
```

The default report is `reports/qualification/hardware-rp2350-rta-stress.json`
(the normal hardware report is preserved). A unique `--report-path` can
instead be supplied for archival. The flag is opt-in and requires an explicit
RP2040 or RP2350 selection and debug execution; it is incompatible with the
standard timing comparison.

| Check | Iterations | Requested inter-iteration delay |
|---|---:|---:|
| HIL-021 nested | 100 | 2 ms |
| HIL-022 caught cross-function exception | 100 | 2 ms |
| HIL-023 burst | 64 | None |
| HIL-024 high-rate | 1000 | 1 ms |
| HIL-025/026/027 sustained windows | 1000 each | 5 ms |

This is 4,264 workload iterations (8,528 expected workload function calls)
plus seven marker calls. The exclusive execution-segment protocol produces
three segments per iteration (caller before call, callee, caller after return),
for 25,598 expected target frames including markers. Six inter-window reconnects and the existing
post-execution reattach probe. Sustained windows are separate, not one
uninterrupted 15-second capture. Pacing delays do not guarantee a particular
call rate; the report measures actual target elapsed time and iteration rate.

Each window requires exact exclusive VM segment transitions for known fixture
function IDs: caller enter/exit, callee enter/exit, caller resume/exit. This
is the native firmware patch 0018 contract, not a nested call-stack trace.
Caught exceptions must likewise resume the caller. A final marker entry/exit, an exact
successful completion message, zero increase in the native ring loss
counter, no host queue overflow and acknowledged RTA OFF. Unexpected extra,
missing, reordered or invalid target events fail qualification. No thresholds
are relaxed on overflow. Unrelated runtime events are counted but are not
claimed as fully validated. Failure is diagnostic evidence, not a firmware
approval. Per-function timing statistics describe individual exclusive segments, not
whole-call latency or WCET. Timing includes tracing overhead. Firmware transport revision is recorded where available, but the
firmware binary hash still needs separate verified provenance.

Only a uniquely named test module is written. Its original small globals
scope is tested before stress functions are added to its namespace. This does
not qualify pagination of larger scopes, which remains a separate firmware/UI
feature. No flashing or boot.py changes.
Existing cleanup retains the fixture if it cannot establish safe completion.

Host-only regression tests:

```powershell
python -m unittest discover -s test -p test_qualification_report.py -v
```
