# MicroPython Studio 2.8.0 release candidate

Status: **UNQUALIFIED / DO NOT PUBLISH** until the gates below have evidence for the candidate commit. The package version is prepared as 2.8.0; no tag, GitHub release, marketplace publication or firmware promotion is created by this PR. The owner decides when to release.

## Integration
PR #114 was merged into the UI branch rather than main. Main at ffaf4fc90c92acbce3da772e9f6b04b08708fa59 still had the registry mismatch that failed the Lint & Unit Test job (149326053754). The candidate incorporates the complete #114 tree and aligns main ancestry. Project and simulator host safety tests are now registered. Project tests exercise the production scaffold with isolated offline services and a temporary directory; simulator tests exercise manifest rejection and exact artifact hashing without downloading or executing QEMU. These do not establish bytecode/flowchart tool execution, interactive wizard behavior or actual emulation. HW stays explicitly NOT COVERED in the host registry.

## Release gates (all pending until evidence exists)
| Gate | Required evidence | Status |
|---|---|---|
| G1 source/inventory | Clean candidate revision, exact manifest/catalog/test registry, all audit checks | Pending |
| G2 automated qualification | CI lint, full npm run qualify, all registered extension-host commands, report.json and index.html, serial simulation jobs | Pending |
| G3 package | CI VSIX artifact, SHA-256, install into clean Windows VS Code, confirm build identity and upgrade from 2.7.1 | Pending |
| G4 installed desktop | Project creation/cancel, all feature headings/search, compact/full, connection indicator, file diff, syntax, sync, backup restore and real drag/drop | Pending |
| G5 physical USB | Dedicated Pico 2 W and ESP32-S3, correct REPL/debug ports, existing sandbox qualification plus guarded FM acceptance below | Pending |
| G6 privacy/security | Zero reported production and development npm vulnerabilities, all Python security jobs, current-source and incremental privacy checks, local historical owner review | Pending |
| G8 REL-14 environment upgrade | Safe automatic customer repair, legacy environment preserved, successful installed 2.7.1 upgrade/recovery evidence on exact VSIX | **BLOCKED** |
| G7 release approval | Review limitations, explicit owner approval, tag only the qualified main commit | Pending |

## Commands on a clean candidate checkout
    npm ci
    npm run audit:features
    npm run qualify:quick
    npm run qualify -- --require-clean
    npm audit --audit-level=low
    npm audit --omit=dev --audit-level=low
    python scripts/privacy_gate.py --snapshot --with-secrets
    npx --no-install vsce package --no-yarn

If vsce is not installed, use the CI-produced VSIX or install a reviewed version of @vscode/vsce. Review the qualification report and actual CI conclusions; never treat mere inventory coverage as a pass. Use npm run sandbox with a dedicated board and owner-selected profile; do not auto-flash production devices.

## New guarded file acceptance (run for each dedicated board)
- Create a unique test folder and text fixture; never use boot.py or main.py for destructive testing. Use safe upload, direct editor save, local save, compare, opt-in sync and download copies. Verify exact bytes after every operation.
- Change target externally, confirm guarded save blocks, verify original and local edits remain. Restore a selected host backup to the same device; wrong-board attempt must block.
- Test cancellation, disconnect, full backup history, invalid UTF-8 and 8 KiB boundaries; inspect ambiguous outcomes before retrying. Confirm no reset or unsolicited execution.
- Check status states, debug/run exclusion, both drag directions, no overwrite of local destination. Clean only the unique fixture directory after inspection.
- Record board, firmware, source commit, extension version, timestamps, results and observed recovery artifacts. Existing sandbox backend pass is not evidence for new extension-host FM paths.

## Remaining limitations
No approved simulator assets, physical qualification pending, no exact MicroPython compiler checks, no automatic wireless liveness, legacy transfers outside guarded backup history. No new hardware or firmware support claims.


## REL-04 / REL-05 download-only release gate

2.8.0 must ship with `src/firmwareReleasePolicy.js` denying all built-in
Pico firmware writes, ESP writes and full-chip erase. There is no runtime
setting, environment-variable or webview bypass. Firmware downloads,
read-only runtime inspection, host recovery export and documented manual
publisher installation remain available. The developer-only hardware sandbox
is excluded from the VSIX. Engineering fault injection tests use isolated
mock policy injection, not a customer-accessible toggle.

Before creating a tag, the owner must:

1. Merge reviewed changes, confirm current main CI, serial baseline and privacy workflow pass,
   and download the `qualification-report`, `qualification-report-windows` and `vsix-package`
   artifacts from that exact successful main push. Complete historical privacy review locally and retain the private acceptance receipt.
2. Install that exact VSIX on a clean Windows environment and verify upgrade,
   desktop workflows and dedicated Pico 2 W / ESP32-S3 physical acceptance.
   Test download-only scope and confirm destructive operations are unavailable.
   Retain the desktop and hardware reports and record their SHA-256 digests.
   Complete REL-14 installed legacy-environment upgrade and recovery acceptance
   on the exact same VSIX and retain its separate evidence digest.
3. In repository Settings → Environments create `release-approval`, restrict
   deployments to the intended version tags, and configure owner-required
   reviewers where supported. Do not create an approval until evidence is
   reviewed. Add an **environment secret**, not a repository-wide secret,
   named `MPS_RELEASE_APPROVAL` with the JSON fields below. Replace every
   placeholder with actual values; never commit this record. The acceptance
   hashes are owner attestations, not independent verification of hardware,
   historical privacy or installed upgrade behavior.

```json
{
  "commit": "<40-character current main SHA>",
  "version": "2.8.0",
  "ci_run_id": 0,
  "serial_run_id": 0,
  "privacy_run_id": 0,
  "vsix_sha256": "<64-character SHA-256 of tested VSIX>",
  "desktop_evidence_sha256": "<64-character SHA-256>",
  "hardware_evidence_sha256": "<64-character SHA-256>",
  "privacy_evidence_sha256": "<64-character SHA-256 of private owner acceptance receipt>",
  "desktop_acceptance": "PASS",
  "hardware_acceptance": "PASS",
  "privacy_acceptance": "OWNER_REVIEW_COMPLETE",
  "environment_upgrade_from": "2.7.1",
  "environment_upgrade_acceptance": "PASS",
  "environment_upgrade_evidence_sha256": "<64-character SHA-256 of private installed upgrade/recovery report>",
  "firmware_policy": "DOWNLOAD_ONLY",
  "owner_approved": true
}
```

4. Only then create the matching version tag on current main. The tag job
   reruns automated qualification, checks the approval and exact successful
   main push run IDs, downloads the approved package and report, verifies
   report identity and cleanliness, VSIX SHA-256, package version, embedded
   build commit and disabled-write policy. Both GitHub and Marketplace/OpenVSX
   publication depend on this gate and consume the same approved artifact,
   not a rebuilt package. Missing/stale/expired artifacts, a moved main,
   failed checks or mismatched approval block publishing.
5. Remove the environment approval secret after release. Do not reuse it
   for a different revision or version.

The environment protection/reviewer setup is a repository-owner action.
No approval, environment secret, tag or release is created by this change.
The host-only tests do not prove physical acceptance.

## REL-06/07 dependency security

Main CI run 48969488022 reported 14 npm development-graph vulnerabilities (1 critical, 6 high, 5 moderate, 2 low); production-only audit reported zero. The new full graph audit is a hard high/critical gate, with raw advisory JSON and a non-forced, review-only remediation patch retained even on failure. Do not apply the patch blindly or use npm audit fix --force. Review individual advisory and package changes, regenerate the lock with npm, and rerun complete qualification. No vulnerability remediation claim until the committed lock passes.

Direct Python tool pins derive primarily from the successful Python 3.11 install in that run. Requests is made explicit; code2flow 2.5.1 is a new candidate dependency. Setup checks exact direct pins and pip check; missing requirements fail closed. Circup browsing cannot silently install host dependencies. Windows and Linux on Python 3.10, 3.11 and 3.13 must install, audit and smoke-check tools in disposable environments. The Python audit uses pip-audit 2.10.1 in a separate auditor venv and records resolved transitive versions. Direct pins are not a hash-locked transitive environment; future lock generation is separate. No MPY ABI compatibility claim: mpy-cross must match the target firmware, and full code2flow rendering needs Graphviz.

Both Node and Python security jobs must pass before VSIX packaging and tag approval. Advisory or compatibility failures block release. Offline policy tests do not establish live dependency audit results. Security evidence is excluded from VSIX.

## REL-06A advisory remediation (CI 48974322032)

The non-forced remediation artifact (16616314894) proposed 14 → 10 npm findings, 1 → 0 critical, 6 → 3 high. Reviewed exact package versions and integrity values for 11 lockfile entries were applied from that artifact; a fresh audit and npm ci are required to confirm the result. Remaining high findings in js-yaml/minimatch/mocha require compatible dependency changes. A read-only CI step produces a major-upgrade candidate package/lock and advisory report for review, without applying it to source or relaxing the gate.

Python CI reported an unfixed DiskCache advisory (PYSEC-2026-2447), brought in by MPFlash; older Python matrix environments also showed setuptools and Soup Sieve findings. Remove MPFlash from the shipped dependency baseline, open official standard firmware pages instead of invoking it, preserve exact debugger firmware routing, and pin setuptools to the reported fixed version 84.1.0. All six matrix jobs must verify actual installation, CLI compatibility and a fresh audit. If an old Studio virtual environment contains retired packages, setup blocks and asks the user to preserve/rename it before creating a clean environment; it never silently uninstalls them. No audit exception has been granted. Destructive firmware operations remain disabled.

The stale release workflow assertion in discoverability.test.js was updated to the current owner-approved artifact gate. Main has also received separate C3 work; this PR does not approve C3 firmware or change its feature status. Remaining npm remediation, Python matrix and full qualification must pass before REL-08.


## REL-06B — audited npm major upgrades

CI artifact 16617124283 from main workflow run 48976320719 contains the
registry-generated major-upgrade candidate and its npm audit. Adopt the
candidate's exact Mocha 12.0.3, Glob 15.0.3 and ESLint 10.17.0 versions and
resolved lock graph. The reconstructed committed lock matches all 182
package-entry checksums and the full canonical JSON checksum of the
artifact (formatting/field order can differ). The candidate audit reports
zero critical/high/low findings, three moderate findings in Mocha and its
nested Glob/Minimatch development dependency chain, and zero production
findings. This is prior candidate evidence, not a fresh audit of the PR.
No advisory is suppressed; retain the full high/critical security gate.
The moderate advisories concern glob expansion/ignore and matching semantics.
Review and track them; tests use repository-owned patterns, not user input.

Use Node 22 in release CI to meet updated build dependency requirements.
Adapt the test runner to the named globSync API and register
test_shared_serial_mux.py in the critical serial feature group, fixing
the registry mismatch in current main without changing C3 functionality.
A clean npm ci, fresh production/full audits, complete VS Code qualification,
all six Python security matrix jobs and packaging must pass before release.
No release approval, merge, or publication is implied.

## Final release preparation — SEC-PRIV-07 / REL-08

This revision removes directly published contact email fields and replaces a test USB serial literal with a generated synthetic identity. The maintainer must review the revised support/contact routes and enable private vulnerability reporting if desired. Historical copies are unaffected. A clean current-source scan is not a clean-history assertion.

Restore the exact npm-normalized lockfile; fresh CI must confirm dependency graph reproducibility and zero reported vulnerabilities. Both Linux and Windows clean host qualification, current-source privacy, and dependency checks are required before packaging. The tag verifier additionally requires exact successful main CI, serial and privacy workflow runs, both platform qualification receipts, the tested VSIX digest and explicit owner attestation of historical privacy review. No privacy exception, firmware promotion or history rewrite is authorized.

Do not tag while any gate is red. If Windows host qualification fails, inspect the local private js-results.json rather than publishing raw logs. Physical and installed-desktop acceptance must be performed on the exact candidate VSIX. The previously reported historical findings and opaque binary objects require local owner review; they cannot be closed by this PR. Keep all private evidence outside public artifacts.

## REL-14 — Mandatory customer upgrade/recovery release hold (P0)

Issue [#164](https://github.com/niwantha33/micropython-studio/issues/164).
Installed customer acceptance exposed a legacy Studio environment containing
retired dependencies. Setup correctly rejects it but currently requires a
manual directory rename. Existing green CI is insufficient to qualify this
upgrade. Do not tag or publish 2.8.0.

The release verifier holds publication with REL14_IMPLEMENTATION_READY=false
until a reviewed implementation integrates and passes upgrade/recovery
regression tests. A separate owner attestation from the installed 2.7.1 to
exact-candidate VSIX upgrade is then required in the release approval record.
Neither requirement waives existing security, privacy, firmware or hardware
gates. Candidate VSIX packaging for engineering tests is still permitted.

Acceptance scenarios: healthy/missing/incomplete/legacy environments,
consent and cancellation, unique backup preservation, locked directories,
concurrent requests, dependency installation failure, interruption, retry,
validation and successful recovery. Build at the canonical venv path; do not
relocate a newly created venv. Never automatically reactivate an incompatible
backup. Keep customer projects, device configuration and user files intact.
Test real Windows 11 upgrade and Linux regressions. Retain private evidence
bound to the tested VSIX and source commit; do not include sensitive local
paths or credentials in public evidence. The hard hold is not an implementation
of migration; all REL-14 functionality and actual tests remain outstanding.

### REL-14A/B implementation candidate

The existing Setup Development Environment command now distinguishes absent,
incomplete, incompatible, compatible and unsafe environment paths. The legacy
package probe uses isolated CPython without site initialization and inspects
distribution metadata rather than importing retired packages. The modal repair
confirmation is required before renaming an existing incompatible/incomplete
environment. Closing or declining the dialog leaves it unchanged.

Setup holds an exclusive directory lock, checks the current device-operation
queue, serial connection and active native debug session, preflights a base
CPython interpreter and rechecks the target directory before preserving it
under a unique backup name. The new venv is created at the canonical path.
Pinned requirements, pip check, the shipped host version checker and a final
compatibility probe must pass before reporting success. Existing compatible
environments retain the normal in-place package update path.

No backup is automatically deleted or reactivated. A failure after backup
preserves the original directory and incomplete replacement. The current lock
rejects an interrupted setup until recovery is implemented; it does not yet
provide crash-journal recovery or coordinate every tool and other running
VS Code instance. Users must close other Studio windows and stop all Python
tools before repair. REL-14C-F remain mandatory, including interrupted setup
recovery, full operation coordination, repair command and exact installed
upgrade acceptance. The publication hold stays false until the entire
REL-14 implementation is qualified.

### REL-14C recovery candidate

Setup persists a local journal before moving an environment or invoking
an installer. The journal uses an atomic replacement and distinguishes
RUNNING, FAILED, UNCERTAIN and READY. A normal installation failure offers
Retry Setup; retry preserves any partial replacement in another unique
backup, creates at the canonical path and repeats full validation. Healthy
environments are reused only when pinned dependency checks already pass;
otherwise a replacement requires consent. There is no in-place package
update or automatic activation of a retired backup.

An interrupted or uncertain installer requires the customer to restart
their computer and explicitly confirm recovery. Live setup owners block
recovery even if the customer confirms. Setup uses a process-aware unique
lease and the legacy lock; stale legacy locks are preserved, not recursively
deleted. PID reuse, unknown lease contents or malformed journals fail closed
and may require support. Restart confirmation is a customer attestation,
not proof that orphaned subprocesses have terminated. Do not click recovery
until the computer has actually restarted. Close other Studio windows and
stop device/Python tools before repair.

No package or project deletion, no automatic rollback, no background
unbounded retries. Journal publication is atomic under normal filesystem
semantics; power-loss durability on all filesystems has not been qualified.
Full coordination with every device/terminal tool and cross-version window,
a discoverable repair command, progress diagnostics and installed legacy
upgrade acceptance remain pending REL-14D-F. Synthetic filesystem regression
tests do not establish actual Windows interruption/reboot behavior.
Publication hold remains active.

### REL-14D/E repair and coordination candidate

Use **MicroPython: Repair Development Environment** from the Command Palette,
the Project feature group or Studio welcome view. Repair explicitly requests
a clean replacement even when the existing interpreter is compatible. It
uses the same consent, backup, journal, installation and validation workflow
as Setup. Stage messages cover checking, base Python, preservation, creation,
installation and validation. Installation errors offer Retry Setup and Show
Output; uncertain interruption requires a real computer restart before
recovery confirmation. Raw subprocess logs stay in the local output channel
and may contain sensitive machine details; review before sharing.

Covered queue operations, CLI subprocesses, serial daemon and the Studio
mpremote terminal publish environment-use leases. Setup checks users before
and after acquiring its maintenance lock; new covered operations fail closed
while maintenance or a non-ready journal exists. Cross-window coordination
applies to participating code paths only. Live owners cannot be cleared;
dead-owner leases require restart confirmation. No running device operation
is forcibly stopped or terminated to acquire a repair lock.

Close other Studio windows, external Python processes, all device terminals,
native debug sessions and other tools before starting repair. Older installed
versions, externally launched processes and uninstrumented paths do not
participate in the lease protocol. Do not claim complete cross-version or
external-process exclusion. The journal is not a hardware readiness check.
Actual Windows installed upgrade/recovery, cross-window stress and device
qualification remain pending; REL-14F and the publication hold are mandatory.

### REL-14F installed upgrade acceptance

The automated controller tests use temporary real CPython venvs and synthetic
distribution metadata, real migration/journal/lease code, mocked installer
network outcomes and scripted consent. They are not an actual 2.7.1 upgrade.
The existing real dependency security matrix and full Windows/Linux suites
must still pass. The release hold remains unchanged.

Use a dedicated Windows 11 VM or disposable Windows account, not your daily
development home. Obtain the trusted original 2.7.1 VSIX and the exact
successful main CI 2.8.0 candidate artifact. Keep both packages and the
matching clean candidate checkout. Install 2.7.1, run its real Setup command,
confirm at least one of MPFlash or DiskCache is installed, close Studio and record baseline.
Record the actual detected set; do not install a missing retired dependency just
for acceptance. A fresh 2.7.1 environment may contain neither; use a genuine
legacy environment from an earlier customer installation. The candidate must
still remove both retired dependencies from the active environment.
No synthetic packages are accepted as a substitute for the owner exercise.

```powershell
$old = 'C:\path\to\micropython-studio-2.7.1.vsix'
$new = 'C:\path\to\exact-candidate.vsix'
code --install-extension "$old" --force
# Run 2.7.1 setup in Studio and close all Studio windows.
$oldDir = "$env:USERPROFILE\.vscode\extensions\niwantha33.micropython-studio-2.7.1"
python test/qualification/installed_upgrade.py baseline --vsix "$old" --installed-extension "$oldDir" --confirm-disposable-account
$baseline = Get-ChildItem private-evidence/rel14-baseline-*.json |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
code --install-extension "$new" --force
# Perform the installed scenarios below before verification.
$newDir = "$env:USERPROFILE\.vscode\extensions\niwantha33.micropython-studio-2.8.0"
python test/qualification/installed_upgrade.py verify --vsix "$new" --installed-extension "$newDir" --baseline "$($baseline.FullName)" --confirm-disposable-account
```

Use actual installed directory names if VS Code appends a platform suffix.
During the installed qualification:
- Run Setup, decline legacy repair and verify original environment unchanged.
  Accept repair without manual renaming; observe backup, progress and validation.
- In the disposable VM, repeat explicit repair with network unavailable.
  Confirm failure and retained backup/partial files; restore connectivity and retry.
- Exercise a locked venv directory, concurrent Studio windows and an active
  participating host tool. Verify no forced termination, overwrite or lost work.
- Interrupt a repair, restart the VM, defer and then explicitly confirm recovery.
  Verify fresh creation and retained backups; never activate the old environment.
- Repeat Setup with a healthy environment and verify no additional backup or
  mutation. Confirm project files and device configuration remain byte-identical
  and normal device discovery, project and development workflows recover.
- Retain private observations of each scenario. Only type PASS for scenarios
  actually performed and verified. A failed scenario blocks acceptance.

The local verifier checks installed VSIX files, actual dependency metadata,
pip check, pinned tool versions, ready journal and the preserved legacy
configuration/distribution metadata digest and a complete relative tree fingerprint
of regular files and directories, including file bytes and empty directories.
Schema-2 receipts are required; record a fresh baseline before upgrading. The
verifier refuses links/junctions, active or interrupted leases, and a dirty or
mismatched candidate checkout. It rechecks the installed package, active
pinned environment and preserved tree after the owner scenarios. It does not
automate UI interaction, prove historical package origin,
or independently attest manual scenario execution. It writes a private
candidate-bound acceptance receipt only after explicit owner responses.
Use its SHA-256 for environment_upgrade_evidence_sha256 after review. Do not
commit receipts. REL14_IMPLEMENTATION_READY stays false until regression
results and installed recovery evidence are reviewed in a separate hold-removal
PR; a source revision change requires requalification against the final VSIX.


### FINAL-01C qualification scope

The full automated suite now tests complete preserved-tree fingerprints,
changed bytes, missing directories, extra files, invalid receipts, idle lease
checks and exact clean-candidate binding. These are synthetic host tests,
not an installed 2.7.1 upgrade. The owner-local Windows exercise above
remains required. Use a genuine disposable legacy environment (not a daily
installation); close all Studio windows and Python tools before taking each
receipt. Do not manually rename the environment, activate preserved backups,
or manufacture retired packages to satisfy acceptance. Keep both VSIX files
and all receipts private. The release hold remains unchanged.

### FINAL-01D — Published firmware bytes and routes

Run the independent read-only **Firmware distribution byte audit** workflow, or from a clean checkout with GitHub CLI authenticated run `node test/qualification/firmware-distribution.cjs`. It checks exact immutable Pico W v2.6.0 and ESP32-S3 preview tags, published asset names and channel, downloads the actual assets via the bounded production HTTPS downloader, compares SHA-256 with the reviewed release pins, validates VERSION and checksum files, and checks UF2 or ESP header structure. It checks weekly binaries and VERSION against LATEST.json at one immutable distribution commit. Weekly consistency does not establish hardware acceptance or independent build provenance. Only the Pico W pin permits verified direct download. S3 remains a preview link; Pico family weekly candidates are browse-only. C3 preview and weekly candidates were not published at audit time (distribution main 7b343cc84b00e182b5c635cc585e74d83f588884); newly observed publication requires reviewed integration, not automatic promotion. S2 remains unavailable. The audit uses no serial ports and never flashes or publishes. A successful available-route audit does not qualify the unavailable boards. Firmware binary structure checks are limited, not device compatibility or physical acceptance. Require fresh green audit for the exact release candidate and retain the report in CI. No release or destructive firmware gate is relaxed.
