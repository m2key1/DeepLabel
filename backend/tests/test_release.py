"""A release names one version and one licence everywhere they are written, and the changelog has its notes."""
import hashlib
import json
import re
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def versions() -> dict[str, str]:
    lock = json.loads((ROOT / 'frontend' / 'package-lock.json').read_text())
    return {
        'backend/pyproject.toml': tomllib.loads((ROOT / 'backend' / 'pyproject.toml').read_text())['project']['version'],
        'frontend/package.json': json.loads((ROOT / 'frontend' / 'package.json').read_text())['version'],
        'frontend/package-lock.json': lock['version'],
        'frontend/package-lock.json packages': lock['packages']['']['version'],
    }


def test_the_backend_and_the_frontend_carry_the_same_version():
    found = versions()
    assert len(set(found.values())) == 1, found


def test_the_changelog_has_notes_for_the_running_version_and_a_place_for_the_next():
    version = versions()['backend/pyproject.toml']
    changelog = (ROOT / 'CHANGELOG.md').read_text()
    assert re.search(rf'^## \[{re.escape(version)}\] - \d{{4}}-\d{{2}}-\d{{2}}$', changelog, re.M), version
    assert re.search(r'^## \[Unreleased\]$', changelog, re.M)
    # Every release heading links to its GitHub release; Unreleased to what has come since.
    assert f'[{version}]: https://github.com/m2key1/DeepLabel/releases/tag/v{version}' in changelog
    assert f'[Unreleased]: https://github.com/m2key1/DeepLabel/compare/v{version}...HEAD' in changelog


def test_deeplabel_is_agpl_and_only_the_client_stays_apache():
    lock = json.loads((ROOT / 'frontend' / 'package-lock.json').read_text())
    named = {
        **{part: tomllib.loads((ROOT / part / 'pyproject.toml').read_text())['project']['license']
           for part in ('backend', 'auth', 'client')},
        'frontend': json.loads((ROOT / 'frontend' / 'package.json').read_text())['license'],
        'frontend lockfile': lock['packages']['']['license'],
    }
    assert named == {'backend': 'AGPL-3.0-only', 'auth': 'AGPL-3.0-only', 'client': 'Apache-2.0',
                     'frontend': 'AGPL-3.0-only', 'frontend lockfile': 'AGPL-3.0-only'}


def test_the_licence_texts_are_the_published_ones_word_for_word():
    texts = {path: hashlib.sha256((ROOT / path).read_bytes()).hexdigest() for path in ('LICENSE', 'client/LICENSE')}
    assert texts == {
        'LICENSE': '0d96a4ff68ad6d4b6f1f30f713b18d5184912ba8dd389f86aa7710db079abcb0',
        'client/LICENSE': 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30',
    }
