import { isNativeShell } from '../lib/nativeTabBar.js';
import { toggleSimpleMode, useSimpleMode } from '../lib/simpleMode.js';

export default function SimpleModeButton() {
  const enabled = useSimpleMode();
  if (!isNativeShell()) return null;
  return (
    <button type="button" aria-pressed={enabled} onClick={toggleSimpleMode}
      className="mt-3 min-h-[44px] w-full rounded-xl border border-line px-3 py-2 text-subhead text-ivory">
      Kompatibilitätsmodus · {enabled ? 'Ein' : 'Aus'}
      <span className="block text-footnote text-sage-muted">Bei verzögerten Tasten die Web-Leiste ohne Haptik nutzen</span>
    </button>
  );
}
