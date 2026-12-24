"""Lokale Prüfmuster für check-ios-release.py, ohne Xcode oder Apple-Konto."""
import json
from pathlib import Path
import plistlib
from subprocess import run
from sys import executable
from tempfile import TemporaryDirectory
import unittest

CHECK = Path(__file__).with_name('check-ios-release.py')
MOBILE = CHECK.resolve().parents[1] / 'mobile'
SOURCE = MOBILE / 'ios/App/App'


class ReleaseCheck(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.app = Path(tmp.name) / 'App.app'
        self.app.mkdir()
        config = json.loads((MOBILE / 'capacitor.config.json').read_text())
        (self.app / 'capacitor.config.json').write_text(json.dumps(config))
        info = plistlib.loads((SOURCE / 'Info.plist').read_bytes())
        info['CFBundleIdentifier'] = config['appId']
        (self.app / 'Info.plist').write_bytes(plistlib.dumps(info, fmt=plistlib.FMT_BINARY))
        self.privacy = self.app / 'PrivacyInfo.xcprivacy'
        manifest = plistlib.loads((SOURCE / self.privacy.name).read_bytes())
        self.privacy.write_bytes(plistlib.dumps(manifest, fmt=plistlib.FMT_BINARY))

    def verify(self, expected_error=None):
        result = run([executable, str(CHECK), '--app', str(self.app)], text=True, capture_output=True)
        if expected_error is None:
            self.assertEqual(result.returncode, 0, result.stderr)
        else:
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(expected_error, result.stderr)

    def test_compiled_plists(self):
        self.verify()

    def test_sdk_manifest_does_not_replace_app_manifest(self):
        sdk = self.app / 'Frameworks/Example.framework'
        sdk.mkdir(parents=True)
        self.privacy.rename(sdk / self.privacy.name)
        self.verify('Eigenes Manifest im Hauptverzeichnis')

    def test_changed_manifest(self):
        data = plistlib.loads(self.privacy.read_bytes())
        data['NSPrivacyCollectedDataTypes'].pop()
        self.privacy.write_bytes(plistlib.dumps(data))
        self.verify('Eigenes Manifest im Hauptverzeichnis')

    def test_different_server(self):
        config = self.app / 'capacitor.config.json'
        data = json.loads(config.read_text())
        data['server']['url'] = 'https://test.invalid'
        config.write_text(json.dumps(data))
        self.verify('freigegebenen HTTPS-Server')


if __name__ == '__main__':
    unittest.main()
