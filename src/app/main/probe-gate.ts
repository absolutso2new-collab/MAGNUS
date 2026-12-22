/**
 * When a live check of a provider (or the tool test) must not be sent: the app is stopped, or the cloud is off.
 * "Off" means off, whoever switched it: the owner's switch or the environment. No data about the switch is a refusal too.
 */
export function probeRefusal(opts: { stopped: boolean; cloud: { value: boolean; locked: boolean; reason?: string | undefined } | undefined }): string | undefined {
  if (opts.stopped) return 'Приложение остановлено кнопкой аварийной остановки. Нажмите «Продолжить».';
  const cloud = opts.cloud;
  if (cloud === undefined) return 'Нет данных о переключателе «Облако»: проверка связи не выполняется';
  if (!cloud.value) return cloud.locked ? `${cloud.reason ?? 'Облако запрещено окружением'}: проверка связи не выполняется` : '«Облако» выключено: проверка связи не выполняется. Включите «Облако» под полем ввода';
  return undefined;
}
