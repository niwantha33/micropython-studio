#!/usr/bin/env python3
"""Record owner-attested FW-09 evidence. Read only; never connect, flash or erase."""
import argparse
import os
from pathlib import Path
import sys
import subprocess

from installed_upgrade import (
    assert_clean_candidate, hash_file, output, package_identity, plain_entry, private_dir, require,
)

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
from verify_release_approval import (  # noqa: E402
    FW09_CHIPS, FW09_POLICY, FW09_SCENARIOS, FW09_SCOPE, validate_firmware_policy,
    validate_fw09_receipt,
)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--vsix", required=True, type=Path)
    parser.add_argument("--installed-extension", required=True, type=Path)
    parser.add_argument("--board", action="append", nargs=5, required=True,
                        metavar=("CHIP", "MODEL", "FLASH_BYTES", "IMAGE", "PRIVATE_EVIDENCE"),
                        help="Repeat for each enabled ESP chip; evidence must cover all scenarios.")
    parser.add_argument("--confirm-dedicated-boards", action="store_true", required=True)
    args = parser.parse_args()
    require(not os.environ.get("CI") and not os.environ.get("GITHUB_ACTIONS"),
            "Owner-local physical acceptance only.")
    root, evidence_dir = private_dir()
    package = package_identity(args.vsix, args.installed_extension, "2.8.0")
    assert_clean_candidate(package["commit"])
    # Compare with the committed Git blob, not Windows' transformed checkout.
    committed_policy = subprocess.check_output(
        ["git", "show", package["commit"] + ":src/firmwareReleasePolicy.js"],
        cwd=root, stderr=subprocess.DEVNULL)
    validate_firmware_policy(
        (args.installed_extension / "src" / "firmwareReleasePolicy.js").read_bytes(),
        committed_policy, FW09_POLICY)
    require(len(args.board) == len(FW09_CHIPS)
            and {row[0] for row in args.board} == set(FW09_CHIPS),
            "A separate physical record is required for all four enabled chips.")

    boards = {}
    snapshots = []
    for chip, model, size, image, evidence in args.board:
        image, evidence = Path(image), Path(evidence)
        require(plain_entry(image).st_size > 0 and plain_entry(evidence).st_size > 0,
                "Image and local physical evidence must not be empty.")
        image_hash, evidence_hash = hash_file(image), hash_file(evidence)
        boards[chip] = {"board_model": model, "flash_bytes": int(size),
                        "image_sha256": image_hash, "evidence_sha256": evidence_hash,
                        "scenarios": dict.fromkeys(FW09_SCENARIOS, "PASS")}
        snapshots.extend(((image, image_hash), (evidence, evidence_hash)))
    receipt = {"schema": 1, "scope": FW09_SCOPE, "status": "PASS", "commit": package["commit"],
               "version": package["version"], "vsix_sha256": package["sha256"], "boards": boards}
    validate_fw09_receipt(receipt, package["commit"], package["version"], package["sha256"])
    print("Confirm only physically completed scenarios on dedicated test boards. No hardware is operated by this script.")
    for chip in FW09_CHIPS:
        for scenario in FW09_SCENARIOS:
            require(input(chip + ": " + scenario + " [type PASS]: ").strip() == "PASS",
                    "Physical acceptance incomplete.")
    assert_clean_candidate(package["commit"])
    require(package_identity(args.vsix, args.installed_extension, "2.8.0") == package,
            "Candidate changed during acceptance.")
    require(all(hash_file(path) == digest for path, digest in snapshots), "Evidence or image changed.")
    output(evidence_dir, "fw09-owner-acceptance-", receipt)


if __name__ == "__main__":
    try:
        main()
    except (Exception, KeyboardInterrupt):
        print("FW-09 physical acceptance: NOT RECORDED (check candidate identity and completed scenarios).")
        sys.exit(1)
