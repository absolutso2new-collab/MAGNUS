/**
 * Can this model look at pictures? By the documentation of the provider; whatever is in doubt is "not confirmed" and counts as no.
 * Gemini models of the current families take images. For the rest nothing was confirmed, so a text model works through the text of the
 * windows and the recognition of the screen.
 */
export function modelSeesImages(provider: string, _model: string): boolean {
  return provider === 'gemini';
}

export const VISION_REFUSAL = 'Модель этого запуска не умеет видеть изображения (не подтверждено по документации провайдера). Работай по ui_tree и screen_ocr; картинки видит Gemini при ключе и согласии.';
