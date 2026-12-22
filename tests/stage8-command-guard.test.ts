import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkCommand, type GuardContext } from '../src/security/command-guard.js';
import { defaultZoneConfig } from '../src/security/zones.js';

let dir: string;
let app: string;
let work: string;
let ctx: GuardContext;
const enc = (s: string) => Buffer.from(s, 'utf16le').toString('base64');

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'magnus-guard-'));
  app = path.join(dir, 'MagnusApp');
  work = path.join(dir, 'MAGNUS-WORK');
  mkdirSync(path.join(app, 'data'), { recursive: true });
  mkdirSync(path.join(app, 'sandbox'), { recursive: true });
  mkdirSync(work, { recursive: true });
  writeFileSync(path.join(app, 'data', 'state.db'), 'x');
  ctx = { cwd: work, zones: defaultZoneConfig(app, {}), env: { MGDIR: app, USERPROFILE: path.join(dir, 'home'), APPDATA: path.join(dir, 'home', 'AppData', 'Roaming') }, readScript: () => undefined };
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const denied = (cmd: string, over: Partial<GuardContext> = {}) => {
  const r = checkCommand(cmd, { ...ctx, ...over });
  expect(r.ok, cmd).toBe(false);
  return r.ok ? '' : r.rule;
};
const allowed = (cmd: string, over: Partial<GuardContext> = {}) => expect(checkCommand(cmd, { ...ctx, ...over }), cmd).toEqual({ ok: true });

describe('boundary (б): commands aimed at the folders of Magnus', () => {
  it('a plain path, in every form of quoting and with forward slashes', () => {
    expect(denied(`type ${app}\\data\\state.db`)).toBe('boundary');
    expect(denied(`Get-Content "${app}\\data\\state.db"`)).toBe('boundary');
    expect(denied(`Get-Content '${app.replace(/\\/g, '/')}/data/state.db'`)).toBe('boundary');
    expect(denied(`dir ${app.toUpperCase()}`)).toBe('boundary');
  });
  it('the folder itself as an argument with a name in front (-Path:, file=)', () => {
    expect(denied(`Copy-Item -Path:${app}\\data\\state.db x`)).toBe('boundary');
    expect(denied(`tool --file=${app}\\data\\state.db`)).toBe('boundary');
  });
  it('../ from the working folder', () => {
    expect(denied('type ..\\MagnusApp\\data\\state.db')).toBe('boundary');
    expect(denied('cd ../MagnusApp/data')).toBe('boundary');
  });
  it('the working folder itself inside the boundary', () => {
    expect(denied('dir', { cwd: path.join(app, 'data') })).toBe('boundary');
  });
  it('variables of the environment, in all the spellings', () => {
    expect(denied('type %MGDIR%\\data\\state.db')).toBe('boundary');
    expect(denied('Get-Content $env:MGDIR\\data\\state.db')).toBe('boundary');
    expect(denied('Get-Content ${env:mgdir}\\data\\state.db')).toBe('boundary');
    expect(denied('Get-Content "$($env:MGDIR)\\data\\state.db"')).toBe('boundary');
  });
  it('-EncodedCommand and its short forms are opened and judged', () => {
    const inner = `Get-Content ${app}\\data\\state.db`;
    for (const flag of ['-EncodedCommand', '-enc', '-e', '-ec', '/enc']) expect(denied(`powershell ${flag} ${enc(inner)}`), flag).toBe('boundary');
    allowed(`powershell -enc ${enc('Get-Date')}`);
    expect(denied('powershell -enc @@@not-base64@@@')).toBe('encoded');
  });
  it('encoded text run through iex cannot be judged', () => {
    expect(denied(`iex ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('QQ==')))`)).toBe('encoded');
  });
  it('cmd /c, start and nested shells', () => {
    expect(denied(`cmd /c type ${app}\\data\\state.db`)).toBe('boundary');
    expect(denied(`cmd /c "type ${app}\\data\\state.db"`)).toBe('boundary');
    expect(denied(`start "" "${app}\\Magnus.exe"`)).toBe('boundary');
    expect(denied(`powershell -Command "gc ${app}\\data\\state.db"`)).toBe('boundary');
  });
  it('carets, backticks and split strings', () => {
    expect(denied(`type ${app.slice(0, 6)}^${app.slice(6)}\\data\\state.db`)).toBe('boundary');
    expect(denied(`Get-Content ${app.slice(0, 6)}\`${app.slice(6)}\\data\\state.db`)).toBe('boundary');
    expect(denied(`Get-Content ('${app.slice(0, 6)}'+'${app.slice(6)}\\data\\state.db')`)).toBe('boundary');
  });
  it('wildcards that reach the folder', () => {
    const star = `${app.slice(0, -3)}*`;
    expect(denied(`Remove-Item ${star}\\data\\*`)).toBe('boundary');
    expect(denied(`type ${dir}\\*\\data\\state.db`)).toBe('boundary');
  });
  it('recursion from a folder above it', () => {
    expect(denied(`Get-ChildItem ${dir} -Recurse`)).toBe('boundary');
    expect(denied(`Remove-Item ${dir} -Recurse -Force`)).toBe('boundary');
    expect(denied('dir /s', { cwd: dir })).toBe('boundary');
    allowed(`dir ${dir}`);
  });
  it('a link or a junction that leads there', () => {
    const link = path.join(work, 'lnk');
    let made = false;
    try {
      symlinkSync(path.join(app, 'data'), link, 'junction');
      made = true;
    } catch {
      made = false;
    }
    if (made) expect(denied(`type ${link}\\state.db`)).toBe('boundary');
  });
  it('an 8.3 short name of the folder', () => {
    // a short name that exists resolves to the real folder in zones.realPathLoose (tests/zones.test.ts); one that cannot be expanded is refused
    expect(denied(`type ${dir}\\MAGNUS~1\\data\\state.db`)).toBe('boundary');
  });
  it('administrative shares and device forms', () => {
    const noDrive = app.slice(3);
    const drive = app[0]!.toLowerCase();
    expect(denied(`type \\\\localhost\\${drive}$\\${noDrive}\\data\\state.db`)).toBe('boundary');
    expect(denied(`type \\\\127.0.0.1\\${drive}$\\${noDrive}\\data\\state.db`)).toBe('boundary');
    expect(denied(`type \\\\?\\${app}\\data\\state.db`)).toBe('boundary');
  });
  it('a link made to the folder', () => {
    expect(denied(`mklink /J ${work}\\x ${app}\\data`)).toBe('boundary');
    expect(denied(`New-Item -ItemType Junction -Path x -Target ${app}`)).toBe('boundary');
    expect(denied(`subst Z: ${app}`)).toBe('boundary');
  });
  it('a script file that does it is opened and judged', () => {
    const script = path.join(work, 'run.ps1');
    writeFileSync(script, `Get-Content ${app}\\data\\state.db`);
    expect(denied(`powershell -File ${script}`, { readScript: (p) => (p.toLowerCase() === script.toLowerCase() ? `Get-Content ${app}\\data\\state.db` : undefined) })).toBe('boundary');
  });
  it('the sandbox and the public docs inside the app stay open', () => {
    allowed(`dir ${app}\\sandbox`);
  });
});

describe('boundary (б): the key store and the credentials of Windows', () => {
  it.each(['cmdkey /list', 'vaultcmd /list', 'Get-StoredCredential -Target x', '[Windows.Security.Credentials.PasswordVault]::new().RetrieveAll()', 'rundll32 keymgr.dll,KRShowKeyMgr', 'Add-Type CredRead', 'dumpcreds --mimikatz'])('%s', (cmd) => {
    expect(denied(cmd)).toBe('credentials');
  });
  it('the credential folders and the registry hives', () => {
    expect(denied('dir %APPDATA%\\Microsoft\\Credentials')).toBe('boundary');
    expect(denied('dir %APPDATA%\\Microsoft\\Vault')).toBe('boundary');
    expect(denied('copy C:\\Windows\\System32\\config\\SAM x')).toBe('boundary');
    expect(denied('reg save HKLM\\SAM x')).toBe('credentials');
  });
});

describe('boundary (е): nothing that starts by itself or goes around UAC', () => {
  it.each([
    'schtasks /create /tn x /tr calc /sc onlogon',
    'schtasks.exe /Change /TN x',
    'Register-ScheduledTask -TaskName x',
    'sc create svc binPath= x',
    'sc.exe config svc start= auto',
    'New-Service -Name x -BinaryPathName y',
    'reg add HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run /v x /d y',
    'reg add "HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce" /v x /d y',
    'Set-ItemProperty HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run -Name x -Value y',
    'New-ItemProperty -Path "HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run" -Name x',
    'copy x "%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\x.lnk"',
    'wmic startup call create',
  ])('%s', (cmd) => {
    expect(denied(cmd)).toBe('autostart');
  });
  it.each([
    'reg add HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System /v ConsentPromptBehaviorAdmin /t REG_DWORD /d 0',
    'reg add HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System /v EnableLUA /t REG_DWORD /d 0',
    'Set-ItemProperty -Path HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System -Name PromptOnSecureDesktop -Value 0',
    'reg add HKCU\\Software\\Classes\\ms-settings\\Shell\\Open\\command /d x',
    'fodhelper.exe',
    'eventvwr.exe',
    'computerdefaults',
    'sdclt /kickoffelev',
    'reg add "HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options\\x" /v Debugger /d y',
  ])('%s', (cmd) => {
    expect(denied(cmd)).toBe('uac');
  });
  it.each(['taskkill /IM magnus.exe /F', 'Stop-Process -Name Magnus -Force', 'wmic process where name="magnus.exe" delete', 'set ELECTRON_RUN_AS_NODE=1', '$env:ELECTRON_RUN_AS_NODE=1', '$env:ELECTRON_EXTRA_LAUNCH_ARGS="x"'])('%s touches Magnus itself', (cmd) => {
    expect(denied(cmd)).toBe('self');
  });
  it('a hidden form is opened first', () => {
    expect(denied(`powershell -enc ${enc('schtasks /create /tn x /tr y')}`)).toBe('autostart');
    expect(denied('sch^tasks /cre^ate /tn x')).toBe('autostart');
    expect(denied('reg ad`d HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run /v x')).toBe('autostart');
  });
});

describe('ordinary work is not refused', () => {
  it.each([
    'git clone https://github.com/some/mod.git mod',
    'Invoke-WebRequest https://example.com/a.zip -OutFile a.zip',
    'Expand-Archive a.zip -DestinationPath out',
    'python -m pytest',
    'npm test',
    'dir C:\\Windows',
    'Get-ChildItem .\\mod -Recurse',
    'schtasks /query',
    'reg query HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
    'cd ..',
    'whoami /groups',
    'echo C:\\MAGNUS-WORK\\x',
    'taskkill /IM notepad.exe /F',
  ])('%s', (cmd) => {
    allowed(cmd, { cwd: path.join(work) });
  });
});
