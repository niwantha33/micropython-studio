# v3.0 SVD engineering baseline

Status: proposed; no implementation or qualification claimed.

## Scope and acceptance gates

| ID | Deliverable and acceptance evidence |
|---|---|
| SVD-01 | Bounded CMSIS-SVD parser; test inheritance, arrays, fields, malformed XML, external entity rejection and resource limits. |
| SVD-02 | Identify exact MCU and firmware capabilities; reject mismatches; unknown devices remain unsupported. |
| SVD-03 | Native firmware register service; enforce target-specific allowlists, alignment and width; reject unsafe addresses. |
| SVD-04 | Versioned CDC protocol with bounded frames, request IDs, timeouts and exclusive transport ownership; test reconnect and cancellation. |
| SVD-05 | Optional peripheral explorer; show address, access, width, provenance and stale/unavailable states. |
| SVD-06 | Decode fields; writes disabled by default; reject reserved bits, unsafe read-modify-write and special write semantics unless explicitly supported. |
| SVD-07 | Bounded polling, cancellation and backpressure; no automatic reads of side-effect registers. |
| SVD-08 | Read-only memory viewer restricted to explicitly permitted regions. |
| SVD-09 | Timestamped sampled register plots; disclose sampling gaps and limits. |
| SVD-10 | Capability-gated CPU context; distinguish sampled firmware context from halted hardware debug. |
| SVD-11 | Threat model, firmware-side enforcement, deny-by-default policy and negative tests. |
| SVD-12 | Host regression, protocol fault injection and owner-approved hardware qualification for RP2040, RP2350, ESP32-C3 and ESP32-S3 individually. |

## Quality gates

QA-01: No known critical regressions; compare against qualified v2.8.0 baseline.

QA-02: Unit, integration and regression tests with explicit results.

QA-03: Validate access on host and firmware; prohibit unrestricted arbitrary memory access.

QA-04: Test disconnects, timeouts, recovery and serial ownership.

QA-05: Accessible, task-oriented UI with actionable errors.

QA-06: Document supported targets, limitations and troubleshooting.

QA-07: Preserve existing project settings and standard firmware workflows.

QA-08: Audit dependencies, SVD redistribution licenses and privacy.

QA-09: Measure latency, polling overhead, CPU and memory; establish budgets before release.

QA-10: Automated qualification with PASS/FAIL/SKIP and exact commit identity; required skips block release.

QA-11: Negotiate capabilities; never infer support from board name alone.

QA-12: Independent review of architecture, code and test evidence.

QA-13: Unsupported firmware degrades gracefully without disrupting existing operations.

QA-14: Test upgrades, rollback and recovery.

QA-15: Marketplace and README claims must match verified capabilities.

## Release controls

Development branch only. No merge, tag or publication without owner approval. Feature disabled by default. Existing flashing, REPL, file transfer and Python debugging must remain available. CDC is a cooperative transport, not a substitute for SWD/JTAG. Do not claim hardware halt, register coverage or timing guarantees without evidence. No physical hardware qualification is claimed until owner evidence is recorded.

## First implementation milestone

Audit existing extension, daemon, debugger and serial ownership paths before choosing integration points. Implement and test a standalone parser first, without modifying production transport or UI. Record exact source baseline and test commands. All gates initially NOT RUN.
