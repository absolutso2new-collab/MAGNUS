/**
 * Manual comparison of local models. Run: npm run eval:models  (or: npm run eval:models -- "model:tag" "other:tag")
 * Each installed model gets the same short requests as the mode "Авто" (the real short prompt and the same JSON protocol of calls)
 * and we count how often it calls the right tool at once instead of talking. Only 127.0.0.1 is used; nothing is changed in the app.
 * Close Magnus first: the models are loaded into the video memory one after another.
 */
import { z } from 'zod';
import { createLoopbackGuardFetch } from '../core/host-guard.js';
import { protocolText, type ToolSpec } from '../core/json-actions.js';
import { EVAL_SCENARIOS, scoreReply, summarize } from '../core/model-eval.js';
import { listInstalledModels } from '../core/ollama-models.js';
import { buildLeanPrompt } from '../mastra/system-prompt.js';
import { computerArgsSchemas } from '../app/shared/computer.js';

const HOST = process.env.OLLAMA_HOST ?? 'http://127.0.0.1:11434';
const NUM_CTX = Number(process.env.OLLAMA_NUM_CTX ?? 8192);
const guarded = createLoopbackGuardFetch();

const schemaOf = (tool: keyof typeof computerArgsSchemas): unknown => z.toJSONSchema(computerArgsSchemas[tool] as never);

const TOOLS: ToolSpec[] = [
  { name: 'open_app', description: 'FAST. Open an installed program or game by the name a person would say.', inputSchema: schemaOf('open_app') },
  { name: 'open_url', description: 'FAST. Open a web page in the browser of the owner.', inputSchema: schemaOf('open_url') },
  { name: 'web_search', description: 'FAST. Search the web.', inputSchema: schemaOf('web_search') },
  { name: 'media_control', description: 'FAST. Play, pause, next, previous, volume.', inputSchema: schemaOf('media_control') },
  { name: 'telegram_send', description: 'FAST. Send a message to a chat in Telegram.', inputSchema: schemaOf('telegram_send') },
  { name: 'screen_read', description: 'Read a window or the screen with the local vision model.', inputSchema: schemaOf('screen_read') },
  { name: 'list_windows', description: 'List the windows on the screen.', inputSchema: schemaOf('list_windows') },
  { name: 'full_mode', description: 'Ask for all tools: the terminal, files, the mouse and keyboard, reading the screen. Call it when no ready-made script can do the request.', inputSchema: { type: 'object', properties: { why: { type: 'string', maxLength: 300 } }, required: ['why'] } },
];

async function ask(model: string, say: string): Promise<{ text: string; ms: number }> {
  const started = Date.now();
  const res = await guarded(`${HOST.replace(/\/$/, '')}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      stream: false,
      format: 'json',
      options: { num_ctx: NUM_CTX, temperature: 0 },
      messages: [
        { role: 'system', content: buildLeanPrompt({ models: [], memory: [] }) },
        { role: 'system', content: protocolText(TOOLS) },
        { role: 'user', content: say },
      ],
    }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = (await res.json()) as { message?: { content?: string } };
  return { text: json.message?.content ?? '', ms: Date.now() - started };
}

async function main(): Promise<void> {
  const listed = await listInstalledModels(HOST, guarded);
  if (!listed.ok) {
    console.error(`Ollama не отвечает: ${listed.reason}`);
    process.exitCode = 1;
    return;
  }
  const wanted = process.argv.slice(2);
  const models = wanted.length > 0 ? wanted : listed.models.filter((m) => !/ocr|embed|vision/i.test(m));
  if (models.length === 0) {
    console.error('Нет моделей для проверки.');
    process.exitCode = 1;
    return;
  }
  for (const model of models) {
    console.log(`\n=== ${model}`);
    const rows: { hit: boolean; ms: number }[] = [];
    for (const sc of EVAL_SCENARIOS) {
      try {
        const r = await ask(model, sc.say);
        const score = scoreReply(r.text, sc, TOOLS);
        rows.push({ hit: score.hit, ms: r.ms });
        console.log(`${score.hit ? 'ДА ' : 'НЕТ'} ${String(r.ms).padStart(5)} мс  «${sc.say}» -> ${score.kind}${score.tool ? ` ${score.tool}` : ''}${score.note ? ` (${score.note})` : ''}`);
      } catch (e) {
        rows.push({ hit: false, ms: 0 });
        console.log(`НЕТ  ошибка  «${sc.say}»: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    const s = summarize(rows);
    console.log(`Итого: ${s.hits}/${s.total} (${s.percent} %), среднее ${s.meanMs} мс`);
  }
}

void main();
