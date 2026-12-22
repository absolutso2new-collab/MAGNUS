/**
 * Manual connectivity check. Run: npm run check:connectivity
 * One request per provider; keys come from environment variables only.
 * Missing key => provider is skipped. Keys and the proxy address are never printed.
 *
 * Env: GEMINI_API_KEY, GROQ_API_KEY, TELEGRAM_BOT_TOKEN,
 *      optional: GEMINI_MODEL, GROQ_MODEL, OLLAMA_HOST, CHECK_TIMEOUT_MS,
 *      MAGNUS_GEMINI_PROXY (http://host:port or http://user:pass@host:port; also read from the keyring)
 * The proxy is used for Gemini only. Groq, Telegram and Ollama go direct.
 */
import { resolveGeminiProxy } from '../core/model-factories.js';
import { probe, type ProbeRow } from '../core/probe.js';
import { redact } from '../core/redact.js';
import { createChainKeyStore, createEnvKeyStore, createKeyringStore } from '../security/key-store.js';

const TIMEOUT_MS = Number(process.env.CHECK_TIMEOUT_MS ?? 10_000);

const proxy = resolveGeminiProxy(createChainKeyStore([createEnvKeyStore(), createKeyringStore()]));
const SECRETS = [process.env.GEMINI_API_KEY, process.env.GROQ_API_KEY, process.env.TELEGRAM_BOT_TOKEN, ...proxy.secrets];

const skipped = (provider: string, envName: string): ProbeRow => ({ provider, status: '-', ms: '-', result: `пропущен (нет ${envName})` });
const signal = () => AbortSignal.timeout(TIMEOUT_MS);

async function main(): Promise<void> {
  const rows: ProbeRow[] = [];

  const gemini = process.env.GEMINI_API_KEY;
  const geminiModel = process.env.GEMINI_MODEL ?? 'gemini-flash-lite-latest';
  const geminiFetch = proxy.baseFetchFor('gemini') ?? fetch;
  rows.push(
    gemini
      ? await probe({
          provider: proxy.enabled ? 'Gemini (через прокси)' : 'Gemini',
          secrets: SECRETS,
          viaProxy: proxy.enabled,
          run: () =>
            geminiFetch(`https://generativelanguage.googleapis.com/v1beta/models/${geminiModel}:generateContent`, {
              method: 'POST',
              headers: { 'content-type': 'application/json', 'x-goog-api-key': gemini },
              body: JSON.stringify({ contents: [{ parts: [{ text: 'ping' }] }], generationConfig: { maxOutputTokens: 8 } }),
              signal: signal(),
            }),
        })
      : skipped(proxy.enabled ? 'Gemini (через прокси)' : 'Gemini', 'GEMINI_API_KEY'),
  );

  const groq = process.env.GROQ_API_KEY;
  const groqModel = process.env.GROQ_MODEL ?? 'openai/gpt-oss-120b';
  rows.push(
    groq
      ? await probe({
          provider: 'Groq',
          secrets: SECRETS,
          run: () =>
            fetch('https://api.groq.com/openai/v1/chat/completions', {
              method: 'POST',
              headers: { 'content-type': 'application/json', authorization: `Bearer ${groq}` },
              body: JSON.stringify({ model: groqModel, messages: [{ role: 'user', content: 'ping' }], max_tokens: 16 }),
              signal: signal(),
            }),
        })
      : skipped('Groq', 'GROQ_API_KEY'),
  );

  const tg = process.env.TELEGRAM_BOT_TOKEN;
  rows.push(
    tg
      ? await probe({ provider: 'Telegram getMe', secrets: SECRETS, run: () => fetch(`https://api.telegram.org/bot${tg}/getMe`, { signal: signal() }) })
      : skipped('Telegram', 'TELEGRAM_BOT_TOKEN'),
  );

  const ollama = (process.env.OLLAMA_HOST ?? 'http://127.0.0.1:11434').replace(/\/$/, '');
  rows.push(await probe({ provider: 'Ollama /api/tags', secrets: SECRETS, run: () => fetch(`${ollama}/api/tags`, { signal: signal() }) }));

  console.log(`\nПроверка связи (таймаут ${TIMEOUT_MS} мс)\n`);
  console.table(rows.map((r) => ({ Провайдер: r.provider, Код: r.status, 'Время, мс': r.ms, Результат: r.result })));
  console.log(`Модели: Gemini = ${geminiModel}, Groq = ${groqModel}`);
  if (proxy.warning) console.log(`Внимание: ${proxy.warning}`);
}

main().catch((err) => {
  console.error(redact(err instanceof Error ? err.message : String(err), SECRETS));
  process.exit(1);
});
