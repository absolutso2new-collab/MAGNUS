import type { VoiceStage, VoiceTimingSummary } from '../shared/voice.js';

const LABELS: ReadonlyArray<[VoiceStage, string]> = [
  ['vad', 'пауза конца фразы'],
  ['stt', 'распознавание'],
  ['model', 'модель до первого слова'],
  ['sentence', 'до первого готового предложения'],
  ['tts', 'озвучка до первого куска'],
  ['play', 'до первого звука'],
  ['total', 'ВСЕГО до первого звука'],
];

/** The summary as plain text: the median per stage and the last exchanges (milliseconds). */
export function timingText(t: VoiceTimingSummary): string {
  if (t.count === 0) return 'Пока нет ни одного голосового обмена.';
  const lines = [`Обменов: ${t.count}. Медиана, мс:`];
  for (const [stage, label] of LABELS) {
    const v = t.median[stage];
    if (v !== undefined) lines.push(`  ${label}: ${v}`);
  }
  lines.push('Последние (vad / распозн. / модель / предл. / tts / звук / всего):');
  for (const r of t.last) lines.push(`  ${[r.vad, r.stt, r.model, r.sentence, r.tts, r.play, r.total].map((v) => v ?? '-').join(' / ')}  ${r.sttEngine ?? '-'}, ${r.ttsEngine ?? '-'}`);
  return lines.join('\n');
}
