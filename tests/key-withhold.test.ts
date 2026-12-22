import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createKeyWithholder } from '../src/app/main/key-withhold.js';
import { readAgentSecrets } from '../src/app/main/secrets.js';
import { createEnvKeyStore } from '../src/security/key-store.js';

// Audit finding 8: the key of DeepSeek / OpenRouter must not reach the agent unless the consent is known to be given.

const CONSENT_KEYS = ['DEEPSEEK_API_KEY', 'OPENROUTER_API_KEY'];
const OTHER = ['GEMINI_API_KEY', 'GROQ_API_KEY', 'MAGNUS_GEMINI_PROXY', 'SOMETHING_ELSE'];
const consentOf = (given: string[]) => () => ({ allowed: (id: string) => given.includes(id) });

describe('createKeyWithholder', () => {
  it('the consent is not loaded yet: every key that needs consent is withheld (the safe side)', () => {
    const withhold = createKeyWithholder(() => undefined);
    for (const k of CONSENT_KEYS) expect(withhold(k), k).toBe(true);
  });

  it('the consent is loaded and not given: withheld; given for one provider: only that key goes', () => {
    expect(createKeyWithholder(consentOf([]))('DEEPSEEK_API_KEY')).toBe(true);
    const withhold = createKeyWithholder(consentOf(['deepseek']));
    expect(withhold('DEEPSEEK_API_KEY')).toBe(false);
    expect(withhold('OPENROUTER_API_KEY')).toBe(true);
  });

  it('only an exact "allowed" lets a key go: anything else (false, undefined, a thrown answer shape) keeps it', () => {
    for (const answer of [false, undefined, null, 0, '', 'yes', 1] as unknown[]) {
      const withhold = createKeyWithholder(() => ({ allowed: () => answer as never }));
      expect(withhold('DEEPSEEK_API_KEY'), String(answer)).toBe(true);
    }
  });

  it('keys of providers that need no consent, the proxy and unknown names are never withheld by this rule', () => {
    for (const consent of [() => undefined, consentOf([])]) {
      const withhold = createKeyWithholder(consent);
      for (const k of OTHER) expect(withhold(k), k).toBe(false);
    }
  });

  it('the consent is asked at every call: a change takes effect on the next read of the secrets', () => {
    let given = false;
    const withhold = createKeyWithholder(() => ({ allowed: () => given }));
    expect(withhold('DEEPSEEK_API_KEY')).toBe(true);
    given = true;
    expect(withhold('DEEPSEEK_API_KEY')).toBe(false);
    given = false;
    expect(withhold('DEEPSEEK_API_KEY')).toBe(true);
  });
});

describe('together with readAgentSecrets (what goes into the init message)', () => {
  const keys = createEnvKeyStore({ GEMINI_API_KEY: 'AIzaSyFAKEKEYFORTESTS1234567890', DEEPSEEK_API_KEY: 'sk-ds-FAKEKEY-1234567890abcdef', OPENROUTER_API_KEY: 'sk-or-v1-FAKEKEY-1234567890abcd' });
  const read = (consent: () => { allowed(id: string): boolean } | undefined) => readAgentSecrets(keys, { warn: () => undefined }, { withhold: createKeyWithholder(consent) });

  it('before the consent is loaded the init message carries no key of DeepSeek or OpenRouter', () => {
    const s = read(() => undefined);
    expect(Object.keys(s)).toEqual(['GEMINI_API_KEY']);
  });

  it('with the consent of one provider only that key is added', () => {
    expect(Object.keys(read(consentOf(['openrouter']))).sort()).toEqual(['GEMINI_API_KEY', 'OPENROUTER_API_KEY']);
  });
});

describe('main uses this function and nothing else to decide', () => {
  it('index.ts builds its withholder with createKeyWithholder over the consent reference, not with its own condition', () => {
    const src = readFileSync('src/app/main/index.ts', 'utf8');
    expect(src).toMatch(/createKeyWithholder\(\(\) => consentRef\)/);
    expect(src).toMatch(/withhold: withholdKey/);
    expect(src).not.toMatch(/consentRef\?\.allowed\([^)]*\) !== true/);
  });
});
