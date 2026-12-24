"""Prüft die iOS-Projektdateien und optional ein lokal gebautes .app-Verzeichnis."""
import argparse
import json
from pathlib import Path
import plistlib
import re
import struct
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parents[1]
MOBILE = ROOT / 'mobile'
IOS = MOBILE / 'ios/App'
SOURCE = IOS / 'App'


def plist(path):
    with path.open('rb') as stream:
        return plistlib.load(stream)


def check(ok, label):
    if not ok:
        raise SystemExit('FEHLER   ' + label)
    print('OK   ' + label)


def info_checks(info, host):
    for name in ['Camera', 'Microphone', 'PhotoLibrary', 'PhotoLibraryAdd']:
        desc = info.get('NS' + name + 'UsageDescription')
        check(isinstance(desc, str) and len(desc.strip()) > 20, 'Zweckangabe für ' + name)
    check(host in info.get('WKAppBoundDomains', []), 'App-Domain in Info.plist')
    check(not info.get('NSAppTransportSecurity', {}).get('NSAllowsArbitraryLoads'), 'Keine globale HTTP-Ausnahme')


def check_privacy(manifest):
    check(manifest.get('NSPrivacyTracking') is False and not manifest.get('NSPrivacyTrackingDomains'),
          'Kein Tracking im DBZ-Manifest deklariert')
    expected = {
        'Name', 'EmailAddress', 'PhoneNumber', 'PhysicalAddress', 'Health', 'SensitiveInfo',
        'EmailsOrTextMessages', 'PhotosorVideos', 'AudioData', 'OtherUserContent',
        'UserID', 'DeviceID', 'ProductInteraction', 'OtherDataTypes',
    }
    rows = manifest.get('NSPrivacyCollectedDataTypes')
    check(isinstance(rows, list) and all(isinstance(row, dict) for row in rows)
          and len(rows) == len(expected)
          and {row.get('NSPrivacyCollectedDataType') for row in rows}
          == {'NSPrivacyCollectedDataType' + name for name in expected},
          'Datenarten entsprechen der geprüften DBZ-Liste, keine Dopplungen')
    check(all(row.get('NSPrivacyCollectedDataTypeLinked') is True
              and row.get('NSPrivacyCollectedDataTypeTracking') is False
              and row.get('NSPrivacyCollectedDataTypePurposes') == ['NSPrivacyCollectedDataTypePurposeAppFunctionality']
              for row in rows), 'Kontobezug und Zweck der Datenarten')
    check(manifest.get('NSPrivacyAccessedAPITypes') == [],
          'Keine eigenen APIs mit Begründungspflicht deklariert')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--app', type=Path, help='Pfad zum gebauten iOS-App-Bundle')
    args = parser.parse_args()
    cfg = json.loads((MOBILE / 'capacitor.config.json').read_text())
    url = urlparse(cfg['server']['url'])
    host = url.hostname
    check(url.scheme == 'https' and host and cfg['server'].get('cleartext') is False, 'HTTPS in Capacitor')
    check(cfg['server']['allowNavigation'] == [host] and cfg['ios']['limitsNavigationsToAppBoundDomains'], 'Navigation auf die App-Domain begrenzt')
    info_checks(plist(SOURCE / 'Info.plist'), host)
    project = (IOS / 'App.xcodeproj/project.pbxproj').read_text()
    check(set(re.findall(r'PRODUCT_BUNDLE_IDENTIFIER = ([^;]+);', project)) == {cfg['appId']}, 'Bundle-ID im Projekt und in Capacitor')
    minimum = set(re.findall(r'IPHONEOS_DEPLOYMENT_TARGET = ([^;]+);', project))
    check(len(minimum) == 1, 'Einheitliche iOS-Mindestversion ' + ', '.join(sorted(minimum)))
    check('CODE_SIGN_ENTITLEMENTS = App/App.entitlements;' in project and
          plist(SOURCE / 'App.entitlements').get('aps-environment') == 'production', 'APNs für Release im Projekt')
    icons = SOURCE / 'Assets.xcassets/AppIcon.appiconset'
    item = next(i for i in json.loads((icons / 'Contents.json').read_text())['images'] if i['size'] == '1024x1024')
    image = (icons / item['filename']).read_bytes()
    check(image.startswith(b'\x89PNG\r\n\x1a\n') and struct.unpack('>II', image[16:24]) == (1024, 1024)
          and image[25] == 2 and b'tRNS' not in image, 'App-Icon mit 1024 × 1024 Pixeln und ohne Alphakanal')
    privacy = SOURCE / 'PrivacyInfo.xcprivacy'
    check(privacy.is_file() and 'PrivacyInfo.xcprivacy in Resources' in project,
          'Eigenes Manifest in den App-Ressourcen')
    expected = plist(privacy)
    check_privacy(expected)
    if args.app:
        info = plist(args.app / 'Info.plist')
        info_checks(info, host)
        check(info.get('CFBundleIdentifier') == cfg['appId'], 'Bundle-ID der gebauten App')
        app_manifest = args.app / privacy.name
        check(app_manifest.is_file() and plist(app_manifest) == expected,
              'Eigenes Manifest im Hauptverzeichnis der gebauten App entspricht der Quelle')
        installed = json.loads((args.app / 'capacitor.config.json').read_text())
        check(installed.get('server') == cfg['server'] and installed.get('ios', {}).get('limitsNavigationsToAppBoundDomains') is True,
              'Gebautes Paket verweist auf den freigegebenen HTTPS-Server')
        manifests = list(args.app.rglob('PrivacyInfo.xcprivacy'))
        for m in manifests:
            check(isinstance(plist(m), dict), 'Manifest lesbar in ' + str(m.relative_to(args.app)))
        print('Datenschutzmanifeste im Bundle', len(manifests))
    else:
        print('OFFEN   Kein gebautes App-Bundle zur Prüfung übergeben.')
    print('OFFEN   Signatur, tatsächliche Zustellung, Datenschutzangaben in App Store Connect und Tests auf Geräten.')


if __name__ == '__main__':
    main()
