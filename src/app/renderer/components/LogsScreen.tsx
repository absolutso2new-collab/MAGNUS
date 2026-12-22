import type { MagnusBridge } from '../../shared/chat.js';
import { LogsBox } from './LogsBox.js';
import { Page } from './ui/index.js';

/** The logs screen. The files are read only while it is open (LogsBox asks main when it appears). */
export function LogsScreen({ bridge }: { bridge: MagnusBridge }) {
  return (
    <Page title="Логи" wide testId="logs-screen">
      <LogsBox bridge={bridge} />
    </Page>
  );
}
