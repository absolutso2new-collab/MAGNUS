import { AutoHome, type AutoHomeState } from './AutoHome.js';

interface Props {
  /** Puts the text into the input. Nothing is sent: sending stays the owner's click or Enter. */
  onPick: (text: string) => void;
  /** The one switch "Авто" of this build: then the screen is the one of stage 12 (AutoHome). */
  auto?: AutoHomeState | undefined;
}

/** Real things the agent can do today (files of the sandbox, code in the answer). Clicking only fills the input. */
const EXAMPLES: ReadonlyArray<{ title: string; text: string; note: string; icon: string }> = [
  { title: 'Посмотреть файлы', text: 'Покажи, какие файлы есть в sandbox.', note: 'нужно «Чтение»', icon: 'M3 6h6l2 2h10v11H3z' },
  { title: 'Прочитать файл', text: 'Прочитай файл в sandbox и кратко опиши, что в нём: ', note: 'нужно «Чтение»; впишите имя файла', icon: 'M6 3h9l3 3v15H6z M9 11h6 M9 15h6' },
  { title: 'Создать файл', text: 'Создай файл заметки.txt с текстом «привет».', note: 'нужна «Запись» и ваше одобрение', icon: 'M12 5v14 M5 12h14' },
  { title: 'Написать код', text: 'Напиши код: ', note: 'ответ с кодом, без запуска', icon: 'M9 8l-5 4 5 4 M15 8l5 4-5 4' },
];

/** A new chat: a greeting and four examples. They only fill the input, the owner sends. */
export function EmptyChat({ onPick, auto }: Props) {
  if (auto !== undefined) return <AutoHome onPick={onPick} auto={auto} />;
  return (
    <div className="empty" data-testid="empty-chat">
      <h2 className="empty__title">Чем помочь?</h2>
      <p className="empty__lead">Напишите, что нужно сделать, или выберите пример: он подставит текст в поле, отправляете вы.</p>
      <div className="empty__grid">
        {EXAMPLES.map((e) => (
          <button key={e.title} type="button" className="empty__card" title={e.text} onClick={() => onPick(e.text)}>
            <svg className="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d={e.icon} />
            </svg>
            <span className="empty__cardtext">
              <span className="empty__cardtitle">{e.title}</span>
              <span className="empty__note">{e.note}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
