import { createLoopbackGuardFetch } from '../../core/host-guard.js';

export interface LocalVisionDeps {
  host?: string;
  model: () => string | null;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export interface LocalVisionResult {
  ok: boolean;
  text: string;
}

export const NO_VISION_MODEL_TEXT = 'Локальная модель зрения не выбрана. Выберите модель (например, richardyoung/xiaomi-ocr-0:latest) в «Моделях и ключах».';
export const OLLAMA_VISION_UNREACHABLE_TEXT = 'Локальная модель зрения не ответила: убедитесь, что Ollama запущена и модель скачана.';

/**
 * Sends an image to the local vision model via Ollama (/api/chat).
 * Security guarantee: traffic goes strictly to loopback (127.0.0.1 / localhost) via createLoopbackGuardFetch.
 */
export function createLocalVision(deps: LocalVisionDeps) {
  const host = deps.host ?? 'http://127.0.0.1:11434';
  const guardedFetch = createLoopbackGuardFetch({ baseFetch: deps.fetch });
  const timeoutMs = deps.timeoutMs ?? 60_000;

  return {
    async read(imageJpegBase64: string, question?: string): Promise<LocalVisionResult> {
      const model = deps.model();
      if (!model) {
        return { ok: false, text: NO_VISION_MODEL_TEXT };
      }
      const prompt = question && question.trim().length > 0
        ? `Ответь кратко и точно на русском по изображению: ${question.trim().slice(0, 500)}`
        : 'Извлеки весь видимый текст с изображения и кратко назови ключевые кнопки, поля и активные элементы интерфейса.';

      const body = {
        model,
        messages: [
          {
            role: 'user',
            content: prompt,
            images: [imageJpegBase64],
          },
        ],
        stream: false,
        keep_alive: '30s',
        options: { num_gpu: 0 },
      };

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const url = `${host.replace(/\/$/, '')}/api/chat`;
        const res = await guardedFetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        clearTimeout(timer);

        if (!res.ok) {
          const errBody = await res.text().catch(() => '');
          return { ok: false, text: `Ошибка локальной модели зрения (${res.status}): ${errBody.slice(0, 200)}` };
        }

        const json = (await res.json()) as { message?: { content?: string } };
        const content = json.message?.content?.trim();
        if (!content) {
          return { ok: true, text: 'Текст на изображении не обнаружен.' };
        }
        return { ok: true, text: content };
      } catch (err: unknown) {
        clearTimeout(timer);
        if (typeof err === 'object' && err !== null && (err as { name?: string }).name === 'HostGuardError') {
          throw err;
        }
        if (typeof err === 'object' && err !== null && (err as { name?: string }).name === 'AbortError') {
          return { ok: false, text: 'Превышено время ожидания ответа от локальной модели зрения (60 сек).' };
        }
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, text: `${OLLAMA_VISION_UNREACHABLE_TEXT} (${msg})` };
      }
    },
  };
}

export type LocalVision = ReturnType<typeof createLocalVision>;
