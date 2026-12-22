const EMBEDDING = /embed|rerank|bge|nomic|minilm|(^|[/:_-])e5([:_-]|$)|(^|[/:_-])gte([:_-]|$)/i;
const VISION = /ocr|vision|llava|moondream|minicpm-v|bakllava|\dvl(?![a-z])|(^|[/:_-])vl([:_-]|$)|-vl/i;
const SIZE = /(?:^|[:\-_/])(\d+(?:\.\d+)?)b(?![a-z])/i;

const sizeOf = (name: string): number | undefined => {
  const m = SIZE.exec(name);
  return m ? Number(m[1]) : undefined;
};

/**
 * Which installed models to use when the owner did not choose: a chat model that fits this computer's memory (the biggest that
 * fits, then the ones with no size in the name, then the smallest of the too big ones) and, apart, a model that reads pictures.
 */
export function pickModels(models: readonly string[], maxBillions: number): { chat: string | undefined; vision: string | undefined; describe: string | undefined } {
  const usable = models.filter((m) => !EMBEDDING.test(m));
  const vision = usable.find((m) => /ocr/i.test(m)) ?? usable.find((m) => VISION.test(m));
  const chats = usable.filter((m) => !VISION.test(m));
  const group = (m: string): number => {
    const s = sizeOf(m);
    return s === undefined ? 1 : s <= maxBillions ? 0 : 2;
  };
  const sorted = [...chats].sort((a, b) => {
    const ga = group(a);
    const gb = group(b);
    if (ga !== gb) return ga - gb;
    const sa = sizeOf(a) ?? 0;
    const sb = sizeOf(b) ?? 0;
    if (sa !== sb) return ga === 2 ? sa - sb : sb - sa;
    const ca = /coder/i.test(a) ? 1 : 0;
    const cb = /coder/i.test(b) ? 1 : 0;
    return ca !== cb ? ca - cb : a.localeCompare(b);
  });
  const describe = usable.find((m) => VISION.test(m) && !/ocr/i.test(m));
  return { chat: sorted[0], vision, describe };
}

export interface AutoConnectDeps {
  scan: () => Promise<{ servers: ReadonlyArray<{ id: string; state: string; models: readonly string[] }>; maxBillions: number }>;
  /** The owner already chose or cleared a model: the setting exists, even if it is empty. */
  touched: () => Promise<boolean>;
  hasCloud: () => boolean;
  chosenChat: () => string | null;
  chosenVision: () => string | null;
  setChat: (model: string) => Promise<unknown>;
  setVision: (model: string) => Promise<unknown>;
  chosenDescribe?: () => string | null;
  setDescribe?: (model: string) => Promise<unknown>;
  notice: (text: string) => Promise<unknown>;
}

/**
 * A fresh install on a computer that already has local models and no key of a cloud service: the models are connected by
 * themselves, so the first message works. Nothing is changed once the owner chose, cleared or added a key: after that it is his choice.
 */
export async function autoConnectLocal(deps: AutoConnectDeps): Promise<{ chat?: string; vision?: string; describe?: string } | undefined> {
  if (deps.hasCloud() || deps.chosenChat() !== null) return undefined;
  try {
    if (await deps.touched()) return undefined;
    const found = await deps.scan();
    const ollama = found.servers.find((s) => s.id === 'ollama' && s.state === 'running');
    if (!ollama || ollama.models.length === 0) return undefined;
    const pick = pickModels(ollama.models, found.maxBillions);
    if (pick.chat === undefined) return undefined;
    await deps.setChat(pick.chat);
    const result: { chat?: string; vision?: string; describe?: string } = { chat: pick.chat };
    if (pick.describe !== undefined && deps.setDescribe && deps.chosenDescribe?.() === null) {
      try {
        await deps.setDescribe(pick.describe);
        result.describe = pick.describe;
      } catch {
        // the describing model is optional
      }
    }
    if (pick.vision !== undefined && deps.chosenVision() === null) {
      try {
        await deps.setVision(pick.vision);
        result.vision = pick.vision;
      } catch {
        // the picture model is optional
      }
    }
    const eyes = `${result.vision ? ` Для картинок и документов подключена «${result.vision}».` : ''}${result.describe ? ` Для описания фотографий подключена «${result.describe}».` : ''}`;
    await deps.notice(`Нашёл на этом компьютере локальную модель «${pick.chat}», ключей облака нет, поэтому подключил её сам.${eyes} Сменить модель или добавить ключ можно в «Моделях и ключах».`).catch(() => undefined);
    return result;
  } catch {
    return undefined;
  }
}
