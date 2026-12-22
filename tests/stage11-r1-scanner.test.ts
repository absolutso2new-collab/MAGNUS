import { describe, expect, it } from 'vitest';
import { cleanTerms, findDataFiles, isOurs, isTextFile, scanText } from '../scripts/scan-package/rules.mjs';

// R1: the scanner of the built package. These samples are made up for the test (nothing here is a real key or a real person).

const ours = (text: string, terms: string[] = []) => scanText('out/main/index.js', text, { terms, strict: true });
const theirs = (text: string) => scanText('node_modules/x/index.js', text, { terms: ['someone'], strict: false });

describe('R1: keys and tokens', () => {
  const samples: [string, string][] = [
    ['Google', 'const k = "AIza' + 'SyA-0123456789abcdefghijklmnopqrstu";'],
    ['Groq', 'key = "gsk_' + 'abcdefghijklmnopqrstuvwxyz0123";'],
    ['sk-', 'k="sk-' + 'proj-abcdefghijklmnopqrstuvwxyz0123456789";'],
    ['GitHub', 'token = "ghp_' + 'abcdefghijklmnopqrstuvwxyz0123456789";'],
    ['Telegram', 'bot = "123456789:AA' + 'abcdefghijklmnopqrstuvwxyzABCDEFG";'],
    ['private key', '-----BEGIN ' + 'RSA PRIVATE KEY-----'],
    ['AWS', 'id = "AKIA' + 'ABCDEFGHIJKLMNOP";'],
  ];
  for (const [name, line] of samples) {
    it(`${name} is found in our code and in third-party code`, () => {
      expect(ours(line).length, name).toBeGreaterThan(0);
      expect(theirs(line).length, name).toBeGreaterThan(0);
    });
  }
  it('a placeholder in a text is not a key', () => {
    expect(ours('const example = "gsk_...";\nconst sk = "sk-xxxx";\nplaceholder: "AIza..."')).toEqual([]);
  });
  it('the findings name the file and the line, never the value', () => {
    const f = ours('a\nb\nkey = "gsk_' + 'abcdefghijklmnopqrstuvwxyz0123";');
    expect(f[0]).toMatchObject({ file: 'out/main/index.js', line: 3 });
    expect(JSON.stringify(f)).not.toContain('abcdefghijklmnopqrstuvwxyz');
  });
});

describe('R1: addresses, paths, names', () => {
  it('an address with a login and a password is found (a proxy of somebody)', () => {
    expect(ours('const p = "http://proxyuser:Zx81qk@203.0.113.7:8080";').length).toBeGreaterThan(0);
    expect(ours('proxy = "socks5://u:p@host.example:1080"').length).toBeGreaterThan(0);
  });
  it('an address without a password is fine', () => {
    expect(ours('const u = "https://api.groq.com/openai/v1"; const l = "http://127.0.0.1:11434";')).toEqual([]);
    expect(ours('protocol://login:password@host:port')).toEqual([]);
  });
  it('a personal user folder is found, placeholders and Public are not', () => {
    expect(ours('const p = "C:\\\\Users\\\\ivanov\\\\AppData";').length).toBeGreaterThan(0);
    expect(ours('const p = "C:/Users/ivanov/Documents";').length).toBeGreaterThan(0);
    expect(ours('"C:\\\\Users\\\\Public\\\\x" "C:\\\\Users\\\\<имя>\\\\x" "C:\\\\Users\\\\%USERNAME%\\\\x" "C:\\\\Users\\\\Default\\\\x"')).toEqual([]);
  });
  it('the project folder of the build computer is found, the working folder of the agent is not', () => {
    expect(ours('const root = "C:\\\\MAGNUS\\\\src";').length).toBeGreaterThan(0);
    expect(ours('workDir: "C:\\\\MAGNUS-WORK"')).toEqual([]);
  });
  it('the names read from the build computer are found in our files only', () => {
    expect(ours('// made by zorro-the-builder', ['zorro-the-builder']).length).toBeGreaterThan(0);
    expect(ours('// MADE BY ZORRO-THE-BUILDER', ['zorro-the-builder']).length).toBeGreaterThan(0);
    expect(theirs('// author someone')).toEqual([]);
  });
  it('short or common names are not used as search terms', () => {
    expect(cleanTerms(['Art', 'user', 'Admin', 'PC', 'ivanov', undefined, ''])).toEqual(['ivanov']);
  });
  it('third-party code gets the keys rule only: a path or an address in it is not a finding', () => {
    expect(theirs('see C:\\\\Users\\\\someone\\\\x and http://u:p@h.example')).toEqual([]);
  });
});

describe('R1: files that are somebody\'s data', () => {
  it('data, key and log files are found by name', () => {
    const f = findDataFiles(['out/main/index.js', 'data/state.db', 'logs/actions.jsonl', 'x/.env', 'x/.env.local', 'cert.pem', 'a/agent-runs.db', 'elevate-pending.json', 'x/app.log', 'secrets.json']);
    expect(f.map((x) => x.file)).toEqual(['data/state.db', 'logs/actions.jsonl', 'x/.env', 'x/.env.local', 'cert.pem', 'a/agent-runs.db', 'elevate-pending.json', 'x/app.log', 'secrets.json']);
  });
  it('third-party files are not judged by name', () => {
    expect(findDataFiles(['node_modules/x/test.log', 'node_modules/y/.env'])).toEqual([]);
  });
  it('our files and third-party files are told apart; only text files are read', () => {
    expect(isOurs('out/main/index.js')).toBe(true);
    expect(isOurs('node_modules/zod/index.js')).toBe(false);
    expect(isOurs('resources/app.asar.unpacked/node_modules/x/a.js')).toBe(false);
    expect(isTextFile('out/main/index.js')).toBe(true);
    expect(isTextFile('assets/icon.ico')).toBe(false);
  });
});
