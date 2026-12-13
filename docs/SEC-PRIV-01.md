# SEC-PRIV-01 — Privacy and data leakage prevention (P0)

Public repositories are not confidential. Do not commit personal details, local
machine paths, credentials, unique device identifiers, raw qualification logs,
backups, or proprietary materials not approved for publication. AI crawlers and
other readers can copy public content; this gate is not access control.

## Before a commit

Install Python 3 and Gitleaks 8.30.1 from its official distribution. From the
repository root run:

```
python -m unittest discover -s scripts -p test_privacy_gate.py
python scripts/privacy_gate.py --staged --with-secrets
```

Optional local pre-commit integration: review existing Git hooks first, install
pre-commit (`python -m pip install pre-commit`), then run `pre-commit install`.
Make Python and Gitleaks available on PATH. The hook is not automatically
installed and can be bypassed. Do not replace existing hooks without review.

## Server gate and history audit

The privacy workflow runs on PRs and main pushes; it scans each introduced
commit, even if a later commit removes a matching line. A manual workflow
dispatch scans reachable history. Require the `privacy-gate` status check in
the main branch ruleset, require review for scanner/workflow changes and
disallow bypass where possible. These settings require owner configuration.
Run the full history audit separately; a passing incremental gate is not a
clean-history assertion.

The scanner checks common home-directory paths, email addresses, MAC formats,
literal device identifiers, private-key markers and forbidden evidence paths,
and invokes Gitleaks for credential patterns. It emits aggregate rule counts
only and suppresses raw Gitleaks output. No raw audit report is uploaded.
Investigate failures locally and privately; do not paste matching lines into
PRs, issues, or public CI logs.

## SEC-PRIV-04 — Current committed source and credentials

Run a separate audit of the complete tracked tree, including unchanged files:

```powershell
python scripts/privacy_gate.py --snapshot --with-secrets
```

This scans the selected commit (HEAD by default), not untracked workspace files
or previous commits. It reports only counts and Gitleaks status. The snapshot
is exported temporarily for the scanner, without checkout filters or symlink
traversal; the temporary directory is removed when the scan finishes. Binary
or non-text entries still require independent review. A successful source
snapshot does not prove history is clean. The independent CI job
`current-source-privacy-audit` runs on PRs and main pushes. Existing findings
must be investigated rather than automatically suppressed.

Keep MicroPython credentials in a project-local, untracked module such as
`secrets.py` and use imports rather than literal assignments in application
code. Use the device's `settings.toml` for CircuitPython and Studio's
VS Code SecretStorage for WebREPL/Web Workflow passwords. Device-side
credential files remain sensitive and must not be shared or backed up publicly.
The root Git and VSIX exclusions and new project ignore template cover common
credential filenames and private-key files. Existing project ignore files are
not changed automatically; add these rules to them yourself. Ignore rules do
not untrack already committed files; review tracked files privately before
removing them from the index, without deleting the local copies.

The incremental gate also detects explicit quoted credential assignments
even when their values have low entropy. Placeholder values used in
documentation are not evidence of a real credential; pattern matching does
not cover all languages, encodings, dynamic values, or secret formats.
Do not treat a passing check as a guarantee of complete protection.

## Public report export

Keep raw evidence and flash backups in private storage. Export only a minimal
allowlisted summary, with no free-text messages or identifiers:

```
python scripts/privacy_gate.py --summary PATH_TO_PRIVATE_JSON
```

The export contains only status and aggregate counts from supported check/test
lists; absent or unknown fields are not copied. Review every public export.
Do not upload the original JSON or archive, including as a public CI artifact.

## SEC-PRIV-03 — Public CI evidence boundary (P0)

The Linux and Windows host qualification jobs export only a fixed JSON receipt:
`report.json` and `firmware-host.json`. The original artifact names and the
fields consumed by the release approval verifier remain unchanged. Raw logs,
HTML, test output, arbitrary free text, file paths and physical hardware
reports are excluded. An invalid, stale or missing input prevents upload;
a failed test cannot be converted to a passing receipt.

Full reports remain local to the runner or local development system. For
physical qualification, use the aggregate summary command above; never
publish the full hardware report. Existing dependency audit artifacts and
firmware release bundles need their own separate publication review. This
change does not sanitize console logs or historical artifacts and does not
provide physical hardware acceptance.

## Limitations and incident response

Pattern matching cannot identify every name, identifier, encoded value, image,
binary, archive, or proprietary fact. Binary deltas are reported as requiring
separate review; do not interpret them as scanned. Email patterns may flag
legitimate contributor contacts; review privately rather than broad exclusions.
Review PR bodies, commit author metadata, issues, release artifacts, workflows
and logs separately. CI cannot prevent exposure when a commit is first pushed.

If something is exposed: stop further publication, remove it from current
content, revoke/rotate credentials immediately if applicable, audit private
copies and logs, and coordinate history cleanup with the repository owner.
History rewrites can disrupt clones and pinned firmware provenance and cannot
recall already copied content. Do not force-push without explicit approval.

## SEC-PRIV-05 — Historical exposure remediation (P0)

Run locally in a complete clone after fetching the intended remotes, branches
and tags. Keep existing refs until their audit is complete. The following
command creates a unique ignored local index without copying secret values:

```powershell
python scripts/history_privacy_audit.py
```

The private index contains commit-level privacy counts and credential finding
locations; it may still contain sensitive filenames. Keep it private, restrict
access to the evidence directory (including inherited Windows permissions),
and never upload it. The tool refuses CI execution and shallow clones and
reports opaque binary deltas separately. Exit 0 means no pattern findings in
scope; 1 means review required; 2 means the audit failed. It scans reachable
local refs, not every remote cache, fork, reflog, deleted object or artifact.

Keep this task P0 until each finding is privately reviewed, active credentials
are revoked or rotated, retired credentials are confirmed invalid and not
reused, remaining exposures are assessed, and the owner approves a remediation
or documented residual-risk decision. Historical credential revocation is not
the same as historical data removal. Never exempt actual credentials from the
new-change gate. Do not rewrite or force-push history without separate owner
approval and a provenance/migration plan. No public issue should contain finding
locations or values. A successful audit run alone does not close this task.

### SEC-PRIV-05B — Local classification and deduplication

After the initial audit, run the read-only triage locally:

```powershell
python scripts/history_privacy_triage.py
```

It scans unique historical blob versions in reachable local refs and creates
a new ignored private triage index. Equal matching source lines are grouped
by rule using ephemeral keyed fingerprints that are not persisted. Path
findings are grouped by exact path and rule. This is deduplication of source
lines and paths, not proof of the number of distinct credentials or people.
The tool also repeats the redacted credential location scan and inventories
unique opaque objects by Git object ID. Binary counts are not comparable
one-to-one with the initial audit's binary delta counts.

Review privacy groups, secret locations and opaque objects locally. The index
contains no matched source lines or credential values, but locations and
object IDs are sensitive and must remain private. All items begin pending
review. Privately record the disposition of each item: false positive,
credential rotated or invalidated, exposure removed, or residual risk
accepted by the owner with justification. Inspect binary and non-text objects
with appropriate offline tools; large blobs and external submodules also
require separate review. Do not execute historical files to inspect them.

Do not treat a retired file as proof that its credential is invalid.
Do not merge findings across distinct values based solely on a common rule.
No history rewriting or deletion is performed. Exit 0 means no pattern
findings or opaque objects in scope, 1 means review required, and 2 means
execution failed. SEC-PRIV-05 remains P0 until owner review is complete.

## SEC-PRIV-06 — Local owner review manager

After updating the repository, regenerate the triage index; the new version
binds it to the examined HEAD and local refs. Run in the same full clone and
do not fetch, switch commits or change refs between triage and review.

```powershell
python scripts/history_privacy_triage.py
$triage = Get-ChildItem private-evidence/history-triage-*.json |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
python scripts/history_privacy_review.py --triage "$($triage.FullName)"
$review = Get-ChildItem private-evidence/history-review-*.json |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
notepad "$($review.FullName)"
```

The checklist contains IDs that correspond to the private triage locations.
Only edit each item's decision and justification. Do not put credential values
in the justification. Possible synthetic fixtures are hints, not approvals.
Binary categories are inferred from filename extensions, not content inspection.
Current exact matches compare historical lines or paths/objects against HEAD;
a missing exact match does not prove that a reformatted secret is absent.
UNKNOWN means that uninspected content prevents a negative conclusion.

Supported decisions:

| Decision | Use |
|---|---|
| PENDING_REVIEW | Not reviewed |
| FALSE_POSITIVE | Verified false positive |
| CREDENTIAL_INVALIDATED | Owner confirms credential is retired or rotated and not reused |
| EXPOSURE_REMOVED | Verified privacy exposure removed from current source, with no exact match |
| RESIDUAL_RISK_ACCEPTED | Explicit, justified owner decision for non-credential findings |
| BINARY_REVIEWED | Owner inspected the opaque object offline |

Each completed decision requires a justification. Do not automatically accept
test files or binary objects, and never execute historical firmware or programs
for inspection. The manager does not verify the truth of an owner's statement.

```powershell
python scripts/history_privacy_review.py --triage "$($triage.FullName)" --review "$($review.FullName)"
```

Only after reviewing every item, verifying credential invalidation and
completing independent current-source remediation, explicitly attest:

```powershell
python scripts/history_privacy_review.py --triage "$($triage.FullName)" --review "$($review.FullName)" --accept-owner
```

The last command revalidates the inventory and its binding, runs the current
source and Gitleaks gate, and writes a private acceptance receipt only if
everything passes. The console acceptance summary contains counts and status
only. The receipt is local owner attestation, not proof of historical deletion,
cryptographic approval, binary safety, or release authorization. Keep all
three private JSON files local. Exit 1 indicates pending review or blocked
acceptance, and exit 2 indicates invalid evidence or execution failure.

## REL-10A — Private automated historical inspection

After updating to the candidate revision, regenerate the triage so that its
HEAD and reachable refs match the current clone. Do not fetch or change refs
between inspection and acceptance.

```powershell
python scripts/history_privacy_triage.py
$triage = Get-ChildItem private-evidence/history-triage-*.json |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
python scripts/history_privacy_inspect.py --triage "$($triage.FullName)"
$page = Get-ChildItem private-evidence/history-inspection-*.html |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
Invoke-Item "$($page.FullName)"
```

The local HTML report displays one item per triage finding, original private
locations, file-signature hints, SHA-256 and bounded ASCII/UTF-16LE
embedded-string rule counts for inspected Git blobs. PE headers, PNG metadata
chunk indicators, JPEG EXIF/XMP signatures and bounded ZIP member scans aid
review. ZIP members are never extracted; unsupported compression, encrypted,
nested, oversized and other unsupported data need manual review. No original
historical file is executed. Objects exceeding 32 MiB and external submodules
are not inspected. String and archive budgets may cause partial results.
This is not malware scanning, signature/provenance verification, complete
secret detection, complete metadata decoding, OCR or visual image review.
Possible synthetic fixture hints and matching credential locations are not
proof of false positives or identical secrets.

Use the dropdown and justification on each item. All decisions start
PENDING_REVIEW. Export review JSON and save or move it into the repository's
ignored private-evidence directory (the browser may default to Downloads).
The HTML uses local script only; no remote assets or network requests are
needed. Do not enter secret values in justification fields. The HTML contains
private paths and object information and must never be published. The report
does not save edits automatically; export before closing the page.

```powershell
$review = Get-ChildItem private-evidence/history-review-*.json |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
python scripts/history_privacy_review.py --triage "$($triage.FullName)" --review "$($review.FullName)"
```

Use the actual exported review file for the matching triage. Only the existing
review manager, after independent current-source qualification and explicit
owner attestation, can record acceptance. The inspector never accepts risk,
rewrites history, approves a release or bypasses the privacy gate. Real
historical inspection is local-only; CI runs synthetic regression tests.
Exit 1 means review required, 2 means inspection failed.



## FINAL-01B — Credential security acceptance

The current-source and range privacy scanners must both pass on the exact
candidate; the historical owner review is separate. Do not weaken default
secret-scanner rules or publish original findings. Use the existing
SEC-PRIV-05/06 and REL-10A steps above for private inspection and owner
acceptance, including binary review. Do not mark historical review complete
on the basis of a green current-source scan.

Run from a clean candidate checkout with the pinned Gitleaks tool:

```powershell
python -m unittest discover -s scripts -p test_privacy_gate.py
python scripts/privacy_gate.py --snapshot --with-secrets
npm run qualify -- --require-clean
```

### Physical credential acceptance (dedicated board, trusted network)

| ID | Check | Required result |
| --- | --- | --- |
| CRED-01 | Configure WebREPL via idle USB Shell | Password input is masked; no plaintext setup script remains in project |
| CRED-02 | Inspect project configuration after legacy migration | Passwords stored separately; no plaintext in device.cfg |
| CRED-03 | Approve the correct board address, open wireless Shell | Only the approved endpoint receives the credential |
| CRED-04 | Reject a changed address without connecting | No connection to the changed address; no automatic credential redirect |
| CRED-05 | Wrong password / server unavailable | Bounded failure; no credential in status or error |
| CRED-06 | Rotate test-board password via normal workflow | Old console closes; a stale reconnect is rejected; reconfigure the approved endpoint |
| CRED-07 | Wireless diagnostics and file-list operation | Endpoint-only metadata; no credential in command arguments or lock filenames |
| CRED-08 | Disable WebREPL or deactivate Studio | Cached binding revoked; old console cannot reconnect |
| CRED-09 | Restart Studio and reopen project | Secure storage survives; approved address retained; no plaintext fallback |

Use a disposable test credential, not a real account password. Inspect
locally; do not capture passwords or the child process environment in
screenshots, shared logs or public artifacts. Record only candidate commit,
board/profile, test IDs, PASS/FAIL and the scope of review. Keep device
backups private outside the repository. Record failures without raw
credentials, then rotate the test-board password. Stock WebREPL is
unencrypted, and same-user/privileged processes can inspect memory and
environment; this is not a transport-encryption certification.

The automated suite covers synthetic credentials, migration, endpoint
approval, project isolation, child argument validation, environment
consumption, revoked console reconnect and queue ownership. It does not
substitute for physical acceptance or historical owner review.
