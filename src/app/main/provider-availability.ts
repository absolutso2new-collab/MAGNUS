import { presetById } from '../../config/provider-presets.js';
import type { MagnusConfig } from '../../config/providers.js';
import { CLOUD_IDS } from '../../security/provider-order.js';

export interface UnusableRow {
  id: string;
  reason: string;
}

/**
 * Why a cloud provider is not in the list of the providers in use, in words for the owner.
 * `cfg` is what the agent would see (a key that main holds back is missing there), `rawSecrets` what main holds.
 */
export function unusableProviders(opts: { cfg: MagnusConfig; rawSecrets: Readonly<Record<string, string>>; consent: (id: string) => boolean }): UnusableRow[] {
  const { cfg, rawSecrets, consent } = opts;
  const out: UnusableRow[] = [];
  for (const s of cfg.skipped) {
    if (s.id === 'ollama') {
      out.push({ id: s.id, reason: 'не выбрана локальная модель' });
      continue;
    }
    const preset = presetById(s.id);
    if (preset && /^no [A-Z0-9_]+_MODEL$/.test(s.reason)) out.push({ id: s.id, reason: 'не выбрана модель' });
    // the key is there but the owner has not agreed yet: told apart from "no key"
    else if (preset?.needsConsent && rawSecrets[preset.keyName] !== undefined && !consent(s.id)) out.push({ id: s.id, reason: 'нужно согласие на отправку данных' });
    else out.push({ id: s.id, reason: 'нет ключа' });
  }
  for (const id of CLOUD_IDS) {
    if (!cfg.providers.some((p) => p.id === id) && !cfg.skipped.some((s) => s.id === id)) out.push({ id, reason: 'не разрешён окружением (MAGNUS_PROVIDER_ORDER)' });
  }
  return out;
}
