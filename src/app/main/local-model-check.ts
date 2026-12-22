import { isThisComputer, OLLAMA_MODEL_NAME } from '../../core/ollama-models.js';
import type { FitResult } from '../shared/discovery.js';

export type { FitResult, FitVerdict } from '../shared/discovery.js';

const GOOD = 'Модель ответила в нужном виде. С инструментами (файлы, терминал, браузер) она, скорее всего, справится; ошибки всё равно возможны, поэтому проверяйте результат.';
const WEAK = 'Модель отвечает, но не держит нужный формат ответа. Магнус общается с маленькими моделями по строгому JSON-протоколу, а ваша его нарушила. Для обычного чата она подойдёт, для работы с инструментами лучше взять модель побольше.';
const FAIL = 'Модель не ответила. Проверьте, что Ollama запущен и модель скачана полностью. Если компьютер слабый, первый ответ может идти дольше времени проверки.';

/**
 * One short request to the local model (R3): does it answer in the strict JSON of the protocol of Magnus? The request goes only to
 * this computer and is started by the owner's button.
 */
export async function checkLocalModel(deps: { host: string; fetch?: typeof fetch; timeoutMs?: number; now?: () => number }, model: string): Promise<FitResult> {
  const now = deps.now ?? (() => Date.now());
  const started = now();
  const base = isThisComputer(deps.host);
  if (base === undefined || !OLLAMA_MODEL_NAME.test(model)) return { verdict: 'fail', text: FAIL, ms: 0 };
  try {
    const res = await (deps.fetch ?? fetch)(`${base.origin}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model,
        stream: false,
        messages: [
          { role: 'system', content: 'Answer with one JSON object and nothing else.' },
          { role: 'user', content: 'Reply with exactly this JSON: {"ok":true}' },
        ],
        options: { temperature: 0, num_predict: 40 },
      }),
      signal: AbortSignal.timeout(deps.timeoutMs ?? 60_000),
    });
    const ms = now() - started;
    if (!res.ok) return { verdict: 'fail', text: FAIL, ms };
    const body = (await res.json()) as { message?: { content?: unknown } };
    const content = typeof body.message?.content === 'string' ? body.message.content : '';
    const cleaned = content.replace(/<think>[\s\S]*?<\/think>/g, '').replace(/^\s*```(?:json)?/i, '').replace(/```\s*$/, '').trim();
    try {
      const parsed = JSON.parse(cleaned) as { ok?: unknown };
      return parsed !== null && typeof parsed === 'object' && parsed.ok === true ? { verdict: 'good', text: GOOD, ms } : { verdict: 'weak', text: WEAK, ms };
    } catch {
      return { verdict: content.trim() === '' ? 'fail' : 'weak', text: content.trim() === '' ? FAIL : WEAK, ms };
    }
  } catch {
    return { verdict: 'fail', text: FAIL, ms: now() - started };
  }
}
