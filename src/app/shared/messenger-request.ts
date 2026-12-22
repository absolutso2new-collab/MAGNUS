export interface MessengerRequest {
  chat: string;
  text: string;
}

const VERB = /(?<![\p{L}])(?:напиши|написать|отправь|отправить|скажи|ответь)(?![\p{L}])\s*([\s\S]*)$/iu;
const APP = '(?:аурограм[\\p{L}]*|ауграм[\\p{L}]*|аюграм[\\p{L}]*|ayugram|aurogram|телеграм[\\p{L}]*|telegram|тг|мессенджер[\\p{L}]*|чат[\\p{L}]*)';
const LEADING_APP = new RegExp(`^(?:в|во|на)\\s+${APP}\\s+`, 'iu');
const ANY_APP = new RegExp(`(?<![\\p{L}])${APP}(?![\\p{L}])`, 'iu');
const WHO = /^(@?[\p{L}\p{N}_]+)\s*([\s\S]*)$/u;
const RELATION = /^(мам|пап|любим|любов|жен|муж|брат|сестр|друг|подруг|доч|сын|бабушк|дедушк|тёт|тет|дяд|шеф|начальник|босс)/iu;
const NOT_A_PERSON = new Set(['мне', 'нам', 'код', 'стих', 'стихи', 'функцию', 'письмо', 'текст', 'статью', 'скрипт', 'программу', 'сообщение', 'ответ', 'пост', 'рассказ', 'песню', 'историю', 'сочинение', 'список', 'план', 'отчёт', 'отчет', 'сайт', 'что', 'как', 'это', 'про', 'для', 'в', 'во', 'на']);

/** "напиши любимой что я её люблю" -> the word to search the chat by (a stem, because the name is in the dative) and the text. */
const stem = (who: string): string => {
  if (who.startsWith('@')) return who;
  const w = who.toLowerCase();
  return w.length >= 6 ? w.slice(0, -2) : w.length >= 4 ? w.slice(0, -1) : w;
};

/**
 * A plain request to write to a contact ("write to the beloved that I love her", "write mom that I will be at seven"): found
 * without a model, which is slow and unsure of itself on such a request. It is taken only when a messenger is named or the
 * contact is a relation (mom, beloved, friend) or a @username; "напиши стих" and "напиши функцию" are not.
 */
export function parseMessengerRequest(text: string): MessengerRequest | undefined {
  const v = VERB.exec(text);
  if (!v) return undefined;
  let rest = (v[1] ?? '').trim();
  rest = rest.replace(/^сообщение\s*[:,—-]?\s*/iu, '');
  for (let i = 0; i < 2; i++) rest = rest.replace(LEADING_APP, '');
  const w = WHO.exec(rest);
  if (!w) return undefined;
  const who = w[1] ?? '';
  let message = (w[2] ?? '').trim().replace(/^(?:что(?![\p{L}])|:|,|—|-)\s*/iu, '').replace(/^сообщение\s*[:,—-]?\s*/iu, '').trim();
  message = message.replace(new RegExp(`^(?:в|во|на)\\s+${APP}\\s*[:,—-]?\\s*`, 'iu'), '').trim();
  message = message.replace(/^[«"“](.*)[»"”]$/su, '$1').trim();
  if (who.length < 2 || message.length < 2 || NOT_A_PERSON.has(who.toLowerCase())) return undefined;
  const cue = ANY_APP.test(text) || who.startsWith('@') || RELATION.test(who);
  if (!cue) return undefined;
  return { chat: stem(who), text: message };
}
