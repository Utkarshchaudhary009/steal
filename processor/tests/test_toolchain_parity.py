from __future__ import annotations

import re
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
WORKFLOW_FILES = (
    ".github/workflows/ci.yml",
    ".github/workflows/steal-processor.yml",
)
MANIFEST_FILES = (
    "cli/package.blood",
    "processor/package.blood",
)

BLOOD_VERSION_RE = re.compile(
    r"^\s*BLOOD_VERSION:\s*[\"']?([^\"'\s#]+)[\"']?(?:\s*(?:#.*)?)?$",
    re.MULTILINE,
)
BLOOD_SHA256_RE = re.compile(
    r"^\s*BLOOD_SHA256:\s*[\"']?([^\"'\s#]+)[\"']?(?:\s*(?:#.*)?)?$",
    re.MULTILINE,
)
TOOLCHAIN_RE = re.compile(
    r"^\s*toolchain:\s*\"([^\"]+)\"\s*$",
    re.MULTILINE,
)
SEMVER_RE = re.compile(r"^\d+\.\d+\.\d+$")
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")


EXPECTED_INSTALL_STEPS = {
    ".github/workflows/ci.yml": 2,
    ".github/workflows/steal-processor.yml": 1,
}
REQUIRED_INSTALL_GUARDS = (
    "--proto '=https' --proto-redir '=https'",
    'echo "${BLOOD_SHA256}  ${ARCHIVE}" | sha256sum -c -',
)


def extract_blood_install_blocks(text: str) -> list[str]:
    lines = text.splitlines()
    blocks: list[str] = []
    i = 0
    while i < len(lines):
        m = re.match(r"^(\s*)-\s+name:\s+Install Blood toolchain\b", lines[i])
        if not m:
            i += 1
            continue
        indent = len(m.group(1))
        chunk: list[str] = []
        i += 1
        while i < len(lines):
            line = lines[i]
            if line.strip() and (len(line) - len(line.lstrip(" "))) <= indent:
                break
            if not line.lstrip().startswith("#"):
                chunk.append(line)
            i += 1
        blocks.append("\n".join(chunk))
    return blocks


def collect_blood_pins(root: Path) -> tuple[dict[str, list[str]], dict[str, list[str]]]:
    versions: dict[str, list[str]] = {}
    sha256s: dict[str, list[str]] = {}

    for rel in WORKFLOW_FILES:
        text = (root / rel).read_text(encoding="utf-8")
        versions[rel] = BLOOD_VERSION_RE.findall(text)
        sha256s[rel] = BLOOD_SHA256_RE.findall(text)

    for rel in MANIFEST_FILES:
        text = (root / rel).read_text(encoding="utf-8")
        versions[rel] = TOOLCHAIN_RE.findall(text)

    return versions, sha256s


class BloodToolchainParityTests(unittest.TestCase):
    def test_blood_versions_and_sha256_match(self) -> None:
        versions, sha256s = collect_blood_pins(REPO_ROOT)

        normalized: dict[str, str] = {}
        for rel, vals in versions.items():
            self.assertTrue(vals, f"{rel} is missing a Blood version/toolchain pin")
            self.assertEqual(
                len(set(vals)),
                1,
                f"{rel} has conflicting Blood version pins: {vals}",
            )
            raw = vals[0]
            if rel in WORKFLOW_FILES:
                self.assertTrue(
                    raw.startswith("v"),
                    f"{rel} BLOOD_VERSION should start with 'v': {raw!r}",
                )
                norm = raw[1:]
            else:
                norm = raw
            self.assertRegex(norm, SEMVER_RE, f"{rel} has invalid Blood version: {raw!r}")
            normalized[rel] = norm

        self.assertEqual(
            len(set(normalized.values())),
            1,
            f"Blood version mismatch across files: {normalized}",
        )

        resolved_shas: dict[str, str] = {}
        for rel, vals in sha256s.items():
            self.assertTrue(vals, f"{rel} is missing BLOOD_SHA256")
            self.assertEqual(
                len(set(vals)),
                1,
                f"{rel} has conflicting BLOOD_SHA256 values: {vals}",
            )
            digest = vals[0]
            self.assertRegex(digest, SHA256_RE, f"{rel} has invalid BLOOD_SHA256: {digest!r}")
            resolved_shas[rel] = digest

        self.assertEqual(
            len(set(resolved_shas.values())),
            1,
            f"BLOOD_SHA256 mismatch across workflows: {resolved_shas}",
        )

        for rel, min_blocks in EXPECTED_INSTALL_STEPS.items():
            blocks = extract_blood_install_blocks((REPO_ROOT / rel).read_text(encoding="utf-8"))
            self.assertGreaterEqual(
                len(blocks),
                min_blocks,
                f"{rel} expected at least {min_blocks} Blood install step(s), found {len(blocks)}",
            )
            for idx, block in enumerate(blocks, start=1):
                for needle in REQUIRED_INSTALL_GUARDS:
                    self.assertIn(
                        needle,
                        block,
                        f"{rel} Blood install step #{idx} is missing {needle!r}",
                    )


if __name__ == "__main__":
    unittest.main()
