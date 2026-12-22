export interface Hardware {
  gpu: string | undefined;
  vramGb: number | undefined;
  ramGb: number;
}

export interface HardwareDeps {
  run: (command: string, args: string[]) => Promise<{ code: number | null; stdout: string }>;
  totalMemBytes: () => number;
}

const VIRTUAL = /basic display|basic render|remote|virtual|parsec|indirect|meta |displaylink|citrix|vmware|hyper-v/i;
const SHARED = /(uhd|iris|hd) graphics|radeon\(tm\) graphics|radeon graphics$/i;

const gbOf = (bytes: number): number => Math.round((bytes / 1024 ** 3) * 10) / 10;

export function parseNvidia(out: string): { gpu: string; vramGb: number } | undefined {
  const line = out.split(/\r?\n/).map((l) => l.trim()).find((l) => l !== '');
  if (line === undefined) return undefined;
  const i = line.lastIndexOf(',');
  if (i < 0) return undefined;
  const mb = Number(line.slice(i + 1).trim());
  const gpu = line.slice(0, i).trim();
  if (gpu === '' || !Number.isFinite(mb) || mb <= 0) return undefined;
  return { gpu, vramGb: Math.round(mb / 1024) };
}

export function parseVideoControllers(json: string): { gpu: string; vramGb: number | undefined } | undefined {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return undefined;
  }
  const list = (Array.isArray(value) ? value : [value]).filter((x): x is { Name?: unknown; Bytes?: unknown } => x !== null && typeof x === 'object');
  const cards = list
    .map((c) => ({ name: typeof c.Name === 'string' ? c.Name.trim() : '', bytes: typeof c.Bytes === 'number' && Number.isFinite(c.Bytes) ? c.Bytes : 0 }))
    .filter((c) => c.name !== '' && !VIRTUAL.test(c.name));
  if (cards.length === 0) return undefined;
  const real = cards.filter((c) => !SHARED.test(c.name) && c.bytes >= 1024 ** 3).sort((a, b) => b.bytes - a.bytes)[0];
  if (real) return { gpu: real.name, vramGb: gbOf(real.bytes) };
  return { gpu: cards[0]!.name, vramGb: undefined };
}

const VIDEO_SCRIPT = [
  "$reg = @{}",
  "Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11cd-bfc1-08002be10318}\\0*' -ErrorAction SilentlyContinue | ForEach-Object { $v = $_.'HardwareInformation.qwMemorySize'; if ($v -is [byte[]]) { $v = [BitConverter]::ToUInt64($v, 0) }; if ($v) { $reg[$_.DriverDesc] = [double]$v } }",
  'Get-CimInstance Win32_VideoController | ForEach-Object { $b = $reg[$_.Name]; if (-not $b) { $b = [double]$_.AdapterRAM }; [pscustomobject]@{ Name = $_.Name; Bytes = $b } } | ConvertTo-Json -Compress',
].join('; ');

/** The video card and the memory, found with fixed commands (no shell, nothing from the outside in the arguments). */
export async function detectHardware(deps: HardwareDeps): Promise<Hardware> {
  const ramGb = Math.max(1, Math.round(deps.totalMemBytes() / 1024 ** 3));
  const nvidia = await deps.run('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits']).catch(() => undefined);
  const fromNvidia = nvidia !== undefined && nvidia.code === 0 ? parseNvidia(nvidia.stdout) : undefined;
  if (fromNvidia) return { gpu: fromNvidia.gpu, vramGb: fromNvidia.vramGb, ramGb };
  const win = await deps.run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', VIDEO_SCRIPT]).catch(() => undefined);
  const fromWindows = win !== undefined && win.code === 0 ? parseVideoControllers(win.stdout) : undefined;
  return { gpu: fromWindows?.gpu, vramGb: fromWindows?.vramGb, ramGb };
}
