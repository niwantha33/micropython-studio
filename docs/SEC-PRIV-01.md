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
