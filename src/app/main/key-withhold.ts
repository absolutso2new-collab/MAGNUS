import { CLOUD_PRESETS } from '../../config/provider-presets.js';

/**
 * Which secrets main keeps to itself. The key of a provider that needs the owner's consent is withheld unless the consent is
 * KNOWN to be given: while the consent is not loaded yet (`consent()` is undefined) every such key is withheld. Keys of providers
 * that need no consent, the proxy and any other name are never withheld here.
 */
export function createKeyWithholder(consent: () => { allowed(providerId: string): boolean } | undefined): (secretName: string) => boolean {
  return (name) => {
    const preset = CLOUD_PRESETS.find((p) => p.keyName === name);
    if (preset === undefined || !preset.needsConsent) return false;
    return consent()?.allowed(preset.id) !== true; // only an exact "allowed" lets the key go; anything else keeps it
  };
}
