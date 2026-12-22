import { z } from 'zod';

export interface Recommendation {
  model: string;
  sizeGb: number;
  text: string;
}

export const VISION_MODEL = { model: 'richardyoung/xiaomi-ocr-0:latest', sizeGb: 1.04, label: 'Xiaomi-OCR-0' } as const;

const gb = (n: number): string => `${+n.toFixed(1)}`.replace('.', ',');

/**
 * The main (thinking) model that fits this computer. Sizes are the downloads of the 4-bit builds. The names are tags of the Ollama
 * library; a tag that does not exist is reported by Ollama when the download starts, nothing else depends on them.
 */
export function recommendChat(hw: { vramGb: number | undefined; ramGb: number }): Recommendation {
  if (hw.vramGb === undefined) {
    if (hw.ramGb >= 16) return { model: 'qwen3:4b', sizeGb: 2.5, text: `Видеокарта не определена, памяти ${hw.ramGb} ГБ: модель будет работать на процессоре, медленнее, чем на видеокарте.` };
    return { model: 'qwen3:1.7b', sizeGb: 1.4, text: `Видеокарта не определена, памяти ${hw.ramGb} ГБ: самая лёгкая модель, работает на процессоре, ответы будут неспешными.` };
  }
  const v = hw.vramGb;
  if (v < 3.5) return { model: 'qwen3:1.7b', sizeGb: 1.4, text: `Видеопамяти ${gb(v)} ГБ: подойдёт самая лёгкая модель, она целиком помещается в видеокарту.` };
  if (v < 7.5) return { model: 'qwen3:4b', sizeGb: 2.5, text: `Видеопамяти ${gb(v)} ГБ: модель среднего размера, быстрая и помещается в видеокарту вместе с моделью зрения.` };
  if (v < 11) return { model: 'qwen3:8b', sizeGb: 5.2, text: `Видеопамяти ${gb(v)} ГБ: хорошая модель, помещается в видеокарту вместе с моделью зрения.` };
  if (v < 20) return { model: 'qwen3:14b', sizeGb: 9.3, text: `Видеопамяти ${gb(v)} ГБ: сильная модель с запасом.` };
  return { model: 'qwen3:32b', sizeGb: 20, text: `Видеопамяти ${gb(v)} ГБ: самая сильная модель из рекомендуемых.` };
}

/** A model that describes photos (the OCR model only reads text). Optional: the owner may skip it. */
export function recommendDescribe(hw: { vramGb: number | undefined; ramGb: number }): Recommendation {
  const v = hw.vramGb;
  if (v === undefined || v < 3.5) return { model: 'moondream:latest', sizeGb: 1.7, text: 'Маленькая модель, описывает фото коротко и в основном по-английски; работает на слабой видеокарте и на процессоре.' };
  if (v < 11) return { model: 'qwen2.5vl:3b', sizeGb: 3.2, text: 'Понимает фото и пишет по-русски; помещается в видеопамять вместе с остальными моделями (они подгружаются по очереди).' };
  return { model: 'qwen2.5vl:7b', sizeGb: 6, text: 'Подробно описывает фото и хорошо пишет по-русски.' };
}

export type SetupJobKind = 'ollama' | 'chat' | 'vision' | 'describe';

export interface SetupJob {
  kind: SetupJobKind;
  model?: string;
  percent: number;
  text: string;
  state: 'running' | 'done' | 'error';
}

export interface SetupPlan {
  hardware: { gpu: string | undefined; vramGb: number | undefined; ramGb: number };
  ollama: 'running' | 'installed' | 'absent';
  installed: string[];
  chat: { has: boolean; model: string | undefined; recommended: Recommendation };
  vision: { has: boolean; model: string | undefined; offered: { model: string; sizeGb: number; label: string } };
  describe: { has: boolean; model: string | undefined; recommended: Recommendation };
  job: SetupJob | null;
  wingetOk: boolean;
}

export const setupRunSchema = z.strictObject({ action: z.enum(['install_ollama', 'pull_chat', 'pull_vision', 'pull_describe', 'cancel']) });
export type SetupRunInput = z.infer<typeof setupRunSchema>;
