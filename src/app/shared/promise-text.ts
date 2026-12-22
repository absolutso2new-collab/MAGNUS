const PROMISE_VERBS = ['открою', 'открываю', 'запущу', 'запускаю', 'сделаю', 'делаю', 'отправлю', 'отправляю', 'напишу', 'пишу', 'нажму', 'нажимаю', 'найду', 'ищу', 'выполню', 'выполняю', 'приступаю', 'создам', 'создаю', 'скачаю', 'скачиваю', 'установлю', 'устанавливаю', 'разверну', 'разворачиваю', 'выберу', 'выбираю', 'проверю', 'проверяю', 'посмотрю', 'смотрю'];
const PROMISE_RE = new RegExp(`(?<![\\p{L}])(?:${PROMISE_VERBS.join('|')})(?![\\p{L}])`, 'iu');

export const looksLikePromise = (text: string): boolean => PROMISE_RE.test(text);

const END = '(?![\\p{L}])';
const START = '(?<![\\p{L}])';
const REST = '[\\p{L}]*';

const STRONG_ACTION = new RegExp(`${START}(?:открой|открыть|запусти|запустить|закрой|закрыть|включи|выключи|скачай|скачать|установи|установить|нажми|кликни|разверни|сверни|перейди|позвони|сделай скриншот)${END}`, 'iu');
const WEAK_ACTION = new RegExp(`${START}(?:напиши|написать|отправь|отправить|найди|найти|ответь)${END}`, 'iu');
const PROGRAM_CUE = new RegExp(
  `${START}(?:аурограм${REST}|aurogram|телеграм${REST}|telegram|ватсап${REST}|whatsapp|вайбер${REST}|viber|дискорд${REST}|discord|вк|vk|чат${REST}|мессенджер${REST}|сообщени${REST}|браузер${REST}|интернет${REST}|блокнот${REST}|ворд${REST}|word|excel|эксел${REST}|рабоч${REST} стол${REST}|окн${REST}|экран${REST}|компьютер${REST}|программ${REST}|файл${REST}|папк${REST})`,
  'iu',
);

/**
 * A request to act on the computer: a verb that only makes sense there (open, start, close, click), or a verb that can also be a plain
 * writing task (write, send, find) together with a program, a chat, a message or the web. "Напиши стих" is not an action.
 */
export const looksLikeComputerAction = (text: string): boolean => STRONG_ACTION.test(text) || (WEAK_ACTION.test(text) && PROGRAM_CUE.test(text));

const REFUSAL_RE = new RegExp(
  `${START}(?:не могу|не в состоянии|не имею (?:доступа|возможности)|нет доступа|нет возможности|нет инструмента|нет прав|не умею|не поддерживаю)${END}|(?:открой|запусти|напиши|отправь)[^.!?]{0,40}(?:сам|сама|сам\\(а\\)|на своём устройстве|на своем устройстве)`,
  'iu',
);

export const looksLikeRefusal = (text: string): boolean => REFUSAL_RE.test(text);


const DONE_CLAIM = new RegExp(`${START}(?:сделано|готово|отправлено|отправил[аи]?|открыл[аи]?|открыто|запущено|запустил[аи]?|нажал[аи]?|выполнено|написал[аи]?)${END}`, 'iu');

/** "Сделано. В Telegram отправлено сообщение": the answer says an action was done, about a program, a chat, a message or the web. */
export const looksLikeDoneClaim = (text: string): boolean => DONE_CLAIM.test(text) && PROGRAM_CUE.test(text);
