import { useState } from 'react';
import { WELCOME_STEPS } from '../welcome.js';
import { Button, Dialog } from './ui/index.js';

interface Props {
  open: boolean;
  onClose: () => void;
}

export function Welcome({ open, onClose }: Props) {
  const [step, setStep] = useState(0);
  const last = step === WELCOME_STEPS.length - 1;
  const current = WELCOME_STEPS[step]!;
  const close = () => {
    setStep(0);
    onClose();
  };
  return (
    <Dialog
      open={open}
      title={current.title}
      onClose={close}
      initialFocus="[data-primary]"
      footer={
        <>
          <Button variant="ghost" onClick={close}>Пропустить</Button>
          {step > 0 ? <Button onClick={() => setStep(step - 1)}>Назад</Button> : null}
          <Button data-primary="" variant="primary" onClick={last ? close : () => setStep(step + 1)}>{last ? 'Начать' : 'Дальше'}</Button>
        </>
      }
    >
      <p className="welcome__step" data-testid="welcome-step">{`Шаг ${step + 1} из ${WELCOME_STEPS.length}`}</p>
      {current.lines.map((l) => (
        <p key={l} className="ds-dialog__text">{l}</p>
      ))}
    </Dialog>
  );
}
