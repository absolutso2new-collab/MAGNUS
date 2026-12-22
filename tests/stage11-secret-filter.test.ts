import { describe, expect, it } from 'vitest';
import { filterSecrets, isSecretFile, SECRET_HIDDEN } from '../src/security/secret-filter.js';

// Audit F15: what the filter let through to the cloud. It stays a net, not a guarantee (the help says so).

const hides = (text: string, secret: string) => {
  const out = filterSecrets(text);
  expect(out, text).not.toContain(secret);
  expect(out, text).toContain(SECRET_HIDDEN);
};
const keeps = (text: string) => expect(filterSecrets(text), text).toBe(text);

describe('F15: names the filter did not know', () => {
  it('DB_PASS=, AUTH=, COOKIE=, SESSION=, CREDENTIALS=, CONNECTION_STRING=', () => {
    hides('DB_PASS=hunter22x', 'hunter22x');
    hides('AUTH=abcdef123456', 'abcdef123456');
    hides('COOKIE=sessionvalue99', 'sessionvalue99');
    hides('SESSION=zzzz1111aaaa', 'zzzz1111aaaa');
    hides('credentials: s3cretValue', 's3cretValue');
    hides('ConnectionString=Server=db;User=sa;Password=xx', 'User=sa');
    hides('connection_string = postgres-local-1234', 'postgres-local-1234');
    hides('STRIPE_KEY=live_abcdef123456', 'live_abcdef123456');
  });
  it('the same names in JSON', () => {
    hides('{"db_pass": "hunter22x"}', 'hunter22x');
    hides('{"auth": "abcdef123456"}', 'abcdef123456');
  });
  it('ordinary words that only contain these letters stay', () => {
    keeps('author: Johnson');
    keeps('bypass: yes please');
    keeps('compass=north');
    keeps('the session was fine');
    keeps('Authentic = something');
  });
});

describe('F15: tables and other forms', () => {
  it('a table of environment variables (gci env:) hides the value of a secret name', () => {
    const table = ['Name                           Value', '----                           -----', 'DB_PASSWORD                    hunter22', 'API_TOKEN                      abcd1234efgh', 'PATH                           C:\\Windows'].join('\n');
    const out = filterSecrets(table);
    expect(out).not.toContain('hunter22');
    expect(out).not.toContain('abcd1234efgh');
    expect(out).toContain('C:\\Windows');
  });
  it('XML: <password>, and <add key="ApiKey" value="...">', () => {
    hides('<password>hunter22</password>', 'hunter22');
    hides('<ApiToken>abcd1234efgh</ApiToken>', 'abcd1234efgh');
    hides('<add key="ApiKey" value="abcd1234efgh"/>', 'abcd1234efgh');
    keeps('<name>Ivan</name>');
  });
  it('arguments: mysql -pSECRET, curl -u user:pass, --password, -Password, Authorization', () => {
    hides('mysql -u root -pSuperSecret1 db', 'SuperSecret1');
    hides('curl -u admin:SuperSecret1 https://x', 'SuperSecret1');
    hides('tool --password SuperSecret1', 'SuperSecret1');
    hides('tool --password=SuperSecret1', 'SuperSecret1');
    hides('Connect-Thing -Password SuperSecret1', 'SuperSecret1');
    hides('Authorization: Basic dXNlcjpwYXNzd29yZA==', 'dXNlcjpwYXNzd29yZA==');
  });
  it('a long hex value next to a key word', () => {
    const hex = 'a'.repeat(20) + '0123456789abcdef0123';
    hides(`secret key: ${hex}`, hex);
    hides(`token ${hex}`, hex);
  });
  it('a commit id and a plain hash without a key word stay', () => {
    keeps('commit 0123456789abcdef0123456789abcdef01234567');
  });
});

describe('F15: files that are secrets by their name', () => {
  const secret = ['C:\\Users\\x\\prod.env', 'C:\\a\\web.config', 'C:\\a\\appsettings.json', 'C:\\a\\appsettings.Production.json', 'C:\\a\\wp-config.php', 'C:\\a\\.htpasswd', 'C:\\a\\unattend.xml', 'C:\\a\\server.rdp', 'C:\\Users\\x\\AppData\\Roaming\\Microsoft\\Windows\\PowerShell\\PSReadLine\\ConsoleHost_history.txt', 'C:\\Users\\x\\.bash_history', 'C:\\Users\\x\\.pgpass'];
  for (const f of secret) it(f, () => expect(isSecretFile(f)).toBe(true));
  it('ordinary files are not', () => {
    for (const f of ['C:\\a\\notes.txt', 'C:\\a\\settings.json', 'C:\\a\\readme.md', 'C:\\a\\config.json']) expect(isSecretFile(f), f).toBe(false);
  });
});

describe('F15: the words that keep a command with a secret file away from the cloud', () => {
  it('the terminal list knows the same files', async () => {
    const { SECRET_WORD } = await import('../src/app/main/computer/computer-service.js');
    for (const cmd of ['gc prod.env', 'type C:\\a\\web.config', 'gc .\\appsettings.Production.json', 'cat ~/.bash_history', 'gc $env:APPDATA\\Microsoft\\Windows\\PowerShell\\PSReadLine\\ConsoleHost_history.txt', 'cat wp-config.php', 'type "C:\\x\\.htpasswd"', 'gc unattend.xml', 'mstsc server.rdp', 'cat .pgpass']) {
      expect(SECRET_WORD.test(cmd), cmd).toBe(true);
    }
    for (const cmd of ['gc notes.txt', 'dir', 'type config.json', 'gc appsettings.txt']) expect(SECRET_WORD.test(cmd), cmd).toBe(false);
  });
});
