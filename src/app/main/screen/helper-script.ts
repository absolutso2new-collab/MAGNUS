/**
 * The text of the helper process of the screen: ONE persistent PowerShell, the same text for every start, built into the app. Its hash is checked
 * before it is sent (see helper.ts); nothing from the model or from a file is ever put into it. Every operation takes structured fields of the
 * request (numbers, short strings, element ids) parsed by `ConvertFrom-Json`, never a string that is run as code: there is no `Invoke-Expression`
 * or `iex` over anything but the embedded script itself (in the bootstrap of helper.ts, not here). ASCII only: it travels as characters.
 * Talks base64(JSON) one per line, both ways.
 *
 * Stage 9 (input): mouse and keyboard through `SendInput`/`SetCursorPos` (outgoing only, Unicode text independent of layout), window focus,
 * move/resize, minimize and a soft close (`WM_CLOSE`), and `ui_invoke`/`ui_set_text` through UI Automation's Invoke/Toggle/Select and Value
 * patterns on an element cached from the last `ui_tree` of this helper (an id from an older window or an older call is "unknown element").
 * `input_state` (idle time and cursor, for the control guard of the owner's own hand) and `focused` (is the focused control a password field)
 * serve the guards in screen-service.ts; the script itself never decides whether an action may run.
 * Still absent on purpose: no global input hooks (`SetWindowsHookEx`, `GetAsyncKeyState`, `GetKeyboardState`: outgoing only, nothing of other
 * programs is read), no process start (`Start-Process`, `New-Object -ComObject`), no network (`Invoke-WebRequest`, `Net.WebClient`), no
 * `SendMessage` (only the one fixed `PostMessage(WM_CLOSE)` of `close_window`, never a message built from the request).
 * NOT run by the tests (they use a made-up helper): checked by hand on a real computer (docs/ACCEPTANCE-SCENARIOS.md).
 */
export const HELPER_SCRIPT = String.raw`$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,System.Drawing,System.Runtime.WindowsRuntime
Add-Type -TypeDefinition @"
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
public class WinRow { public long H; public string Title; public uint Pid; public int X, Y, W, Ht; public bool Elevated; }
public static class N {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint a, bool i, uint pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr p, uint a, out IntPtr t);
  [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr t, int c, out int v, int len, out int ret);
  static bool Elevated(uint pid) {
    IntPtr p = OpenProcess(0x1000, false, pid);
    if (p == IntPtr.Zero) return true;
    IntPtr t; bool r = true;
    if (OpenProcessToken(p, 8, out t)) { int v; int ret; if (GetTokenInformation(t, 20, out v, 4, out ret)) r = v != 0; CloseHandle(t); }
    CloseHandle(p); return r;
  }
  static WinRow Row(IntPtr h) {
    RECT r; if (!GetWindowRect(h, out r)) return null;
    StringBuilder sb = new StringBuilder(512); GetWindowText(h, sb, 512);
    uint pid; GetWindowThreadProcessId(h, out pid);
    WinRow w = new WinRow(); w.H = h.ToInt64(); w.Title = sb.ToString(); w.Pid = pid; w.X = r.L; w.Y = r.T; w.W = r.R - r.L; w.Ht = r.B - r.T; w.Elevated = Elevated(pid);
    return w;
  }
  public static List<WinRow> List() {
    List<WinRow> l = new List<WinRow>();
    EnumWindows(delegate(IntPtr h, IntPtr x) {
      if (!IsWindowVisible(h)) return true;
      WinRow w = Row(h);
      if (w != null && w.Title.Length > 0 && w.W > 0 && w.Ht > 0) l.Add(w);
      return true;
    }, IntPtr.Zero);
    return l;
  }
  public static WinRow Foreground() { return Row(GetForegroundWindow()); }
  [StructLayout(LayoutKind.Sequential)] struct POINT { public int X, Y; }
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [StructLayout(LayoutKind.Sequential)] struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO p);
  [DllImport("kernel32.dll")] static extern uint GetTickCount();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr wp, IntPtr lp);
  public static long[] Cursor() { POINT p; GetCursorPos(out p); return new long[] { p.X, p.Y }; }
  public static void MoveCursor(int x, int y) { SetCursorPos(x, y); }
  public static uint IdleMs() { LASTINPUTINFO li = new LASTINPUTINFO(); li.cbSize = (uint)Marshal.SizeOf(li); if (!GetLastInputInfo(ref li)) return 0; return unchecked(GetTickCount() - li.dwTime); }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] struct INPUT { [FieldOffset(0)] public int type; [FieldOffset(8)] public MOUSEINPUT mi; [FieldOffset(8)] public KEYBDINPUT ki; }
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  const uint KEYEVENTF_EXTENDEDKEY = 0x0001, KEYEVENTF_KEYUP = 0x0002, KEYEVENTF_UNICODE = 0x0004;
  static void Send(INPUT i) { INPUT[] a = new INPUT[] { i }; SendInput(1, a, Marshal.SizeOf(typeof(INPUT))); }
  public static void MouseButton(uint flags) { INPUT i = new INPUT(); i.type = 0; i.mi.dwFlags = flags; Send(i); }
  public static void Wheel(int amount) { INPUT i = new INPUT(); i.type = 0; i.mi.dwFlags = 0x0800; i.mi.mouseData = unchecked((uint)(amount * 120)); Send(i); }
  public static void KeyEvent(ushort vk, bool up, bool extended) { INPUT i = new INPUT(); i.type = 1; i.ki.wVk = vk; uint f = up ? KEYEVENTF_KEYUP : 0; if (extended) f |= KEYEVENTF_EXTENDEDKEY; i.ki.dwFlags = f; Send(i); }
  public static void UnicodeChar(char c, bool up) { INPUT i = new INPUT(); i.type = 1; i.ki.wScan = c; uint f = KEYEVENTF_UNICODE; if (up) f |= KEYEVENTF_KEYUP; i.ki.dwFlags = f; Send(i); }
}
"@
[void][N]::SetProcessDpiAwarenessContext([IntPtr]::new(-4))
$script:procs=@{}
$script:elements=@{}
function ProcName($id){ if(-not $script:procs.ContainsKey($id)){ try{ $script:procs[$id]=((Get-Process -Id $id).ProcessName+'.exe') }catch{ $script:procs[$id]='' } }; $script:procs[$id] }
function WinObj($w){ if($null -eq $w){ return $null }; @{hwnd=$w.H; title=$w.Title; process=(ProcName $w.Pid); pid=$w.Pid; rect=@{x=$w.X;y=$w.Y;w=$w.W;h=$w.Ht}; elevated=$w.Elevated} }
$script:VK=@{
  'backspace'=0x08;'tab'=0x09;'enter'=0x0D;'return'=0x0D;'shift'=0x10;'ctrl'=0x11;'control'=0x11;'alt'=0x12;'pause'=0x13;'capslock'=0x14;'escape'=0x1B;'esc'=0x1B;'space'=0x20;
  'pageup'=0x21;'pagedown'=0x22;'end'=0x23;'home'=0x24;'left'=0x25;'up'=0x26;'right'=0x27;'down'=0x28;'printscreen'=0x2C;'insert'=0x2D;'delete'=0x2E;'del'=0x2E;
  'win'=0x5B;'lwin'=0x5B;'rwin'=0x5C;
  'f1'=0x70;'f2'=0x71;'f3'=0x72;'f4'=0x73;'f5'=0x74;'f6'=0x75;'f7'=0x76;'f8'=0x77;'f9'=0x78;'f10'=0x79;'f11'=0x7A;'f12'=0x7B;
  'numlock'=0x90;'scrolllock'=0x91;'lshift'=0xA0;'rshift'=0xA1;'lctrl'=0xA2;'rctrl'=0xA3;'lalt'=0xA4;'ralt'=0xA5;
  'volumemute'=0xAD;'volumedown'=0xAE;'volumeup'=0xAF;'medianext'=0xB0;'mediaprev'=0xB1;'mediastop'=0xB2;'mediaplay'=0xB3
}
function KeyOf($name){
  $low=([string]$name).ToLowerInvariant()
  if($script:VK.ContainsKey($low)){ return [uint16]$script:VK[$low] }
  if($low.Length -eq 1){
    $ch=$low[0]
    if($ch -ge '0' -and $ch -le '9'){ return [uint16][byte][char]$ch }
    if($ch -ge 'a' -and $ch -le 'z'){ return [uint16][byte][char]([string]$ch).ToUpperInvariant()[0] }
  }
  throw ('unknown key: '+$name)
}
function IsExtendedVk($vk){ return (@(0x21,0x22,0x23,0x24,0x25,0x26,0x27,0x28,0x2D,0x2E,0x5B,0x5C,0x90,0xA3,0xA5) -contains $vk) }
function TapKey($name){ $vk=KeyOf $name; $ext=IsExtendedVk $vk; [N]::KeyEvent($vk,$false,$ext); Start-Sleep -Milliseconds 10; [N]::KeyEvent($vk,$true,$ext) }
function Combo($names){
  $vks=@(); foreach($n in $names){ $vks+=(KeyOf $n) }
  foreach($vk in $vks){ [N]::KeyEvent($vk,$false,(IsExtendedVk $vk)) }
  Start-Sleep -Milliseconds 10
  for($i=$vks.Count-1;$i -ge 0;$i--){ [N]::KeyEvent($vks[$i],$true,(IsExtendedVk $vks[$i])) }
}
function TypeUnicode($text){
  foreach($ch in ([string]$text).ToCharArray()){
    [N]::UnicodeChar($ch,$false)
    [N]::UnicodeChar($ch,$true)
    Start-Sleep -Milliseconds 5
  }
}
function ClickAt($button,$double){
  $down=0x0002; $up=0x0004
  if($button -eq 'right'){ $down=0x0008; $up=0x0010 }
  [N]::MouseButton($down); Start-Sleep -Milliseconds 20; [N]::MouseButton($up)
  if($double){ Start-Sleep -Milliseconds 60; [N]::MouseButton($down); Start-Sleep -Milliseconds 20; [N]::MouseButton($up) }
}
function Walk($el,$depth,$max,$indent,[ref]$count,$out,$pw){
  if($count.Value -ge 400){ return }
  $count.Value++
  $id='e'+$count.Value
  $script:elements[$id]=$el
  $r=$el.Current.BoundingRectangle
  $isPw=$el.Current.IsPassword
  if($isPw){ [void]$pw.Add($id) }
  $name=[string]$el.Current.Name; if($name.Length -gt 80){ $name=$name.Substring(0,80) }
  if($isPw){ $name='' }
  $line=(' ' * $indent)+$id+' '+(($el.Current.ControlType.ProgrammaticName) -replace 'ControlType\.','')+' "'+($name -replace '"',"'")+'"'
  if(-not $r.IsEmpty){ $line+=' ['+[int]$r.X+','+[int]$r.Y+','+[int]$r.Width+','+[int]$r.Height+']' }
  if(-not $el.Current.IsEnabled){ $line+=' disabled' }
  if($isPw){ $line+=' PASSWORD' }
  [void]$out.Add($line)
  if($depth -ge $max){ return }
  $walker=[System.Windows.Automation.TreeWalker]::ControlViewWalker
  $c=$walker.GetFirstChild($el)
  while($null -ne $c){ Walk $c ($depth+1) $max ($indent+1) $count $out $pw; $c=$walker.GetNextSibling($c) }
}
function Await($op,$type){
  $tick=[string][char]96
  $m=([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq ('IAsyncOperation'+$tick+'1') })[0]
  $t=$m.MakeGenericMethod($type).Invoke($null,@($op)); [void]$t.Wait(-1); $t.Result
}
function Ocr($x,$y,$w,$h){
  [void][Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
  [void][Windows.Graphics.Imaging.BitmapDecoder,Windows.Foundation,ContentType=WindowsRuntime]
  [void][Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Foundation,ContentType=WindowsRuntime]
  $bmp=New-Object System.Drawing.Bitmap ([int]$w),([int]$h)
  $g=[System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen([int]$x,[int]$y,0,0,$bmp.Size); $g.Dispose()
  $ms=New-Object System.IO.MemoryStream; $bmp.Save($ms,[System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
  $ras=New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
  $dw=New-Object Windows.Storage.Streams.DataWriter($ras); $dw.WriteBytes($ms.ToArray()); [void](Await ($dw.StoreAsync()) ([uint32])); $ras.Seek(0)
  $dec=Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($ras)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $sb=Await ($dec.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  $note=''
  $ru=[Windows.Globalization.Language]::new('ru')
  if([Windows.Media.Ocr.OcrEngine]::IsLanguageSupported($ru)){ $eng=[Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($ru); $lang='ru' }
  else { $eng=[Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages(); $lang='profile'; $note='no-russian-pack' }
  if($null -eq $eng){ throw 'text recognition is not available on this computer' }
  $res=Await ($eng.RecognizeAsync($sb)) ([Windows.Media.Ocr.OcrResult])
  $lines=@(); foreach($l in $res.Lines){ if($l.Words.Count -eq 0){ continue }; $a=$l.Words[0].BoundingRect; $b=$l.Words[$l.Words.Count-1].BoundingRect; $lines+=@{text=$l.Text; x=[int]($x+$a.X); y=[int]($y+$a.Y); w=[int]($b.X+$b.Width-$a.X); h=[int]$a.Height} }
  @{text=$res.Text; lines=$lines; language=$lang; note=$note}
}
function Do-Op($r){
  switch($r.op){
    'ping' { return @{pong=$true} }
    'list_windows' { return @{windows=@([N]::List() | ForEach-Object { WinObj $_ })} }
    'foreground' { return @{window=(WinObj ([N]::Foreground()))} }
    'ui_tree' {
      $script:elements=@{}
      $root=[System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]::new([long]$r.window))
      $out=New-Object System.Collections.ArrayList; $pw=New-Object System.Collections.ArrayList; $cnt=0
      $max=6; if($r.depth){ $max=[int]$r.depth }
      Walk $root 0 $max 0 ([ref]$cnt) $out $pw
      return @{text=($out -join [Environment]::NewLine); passwordIds=@($pw)}
    }
    'ocr' { return (Ocr $r.x $r.y $r.w $r.h) }
    'input_state' { $c=[N]::Cursor(); return @{idleMs=[int][N]::IdleMs(); cursor=@{x=$c[0];y=$c[1]}} }
    'focused' { $el=[System.Windows.Automation.AutomationElement]::FocusedElement; return @{isPassword=($null -ne $el -and $el.Current.IsPassword)} }
    'mouse_move' { [N]::MoveCursor([int]$r.x,[int]$r.y); return @{} }
    'mouse_click' { [N]::MoveCursor([int]$r.x,[int]$r.y); ClickAt $r.button $r.double; return @{} }
    'mouse_drag' {
      $fx=[int]$r.fromX; $fy=[int]$r.fromY; $tx=[int]$r.toX; $ty=[int]$r.toY
      [N]::MoveCursor($fx,$fy); [N]::MouseButton(0x0002); Start-Sleep -Milliseconds 30
      for($s=1;$s -le 10;$s++){
        $cx=[int]([Math]::Round($fx + ($tx - $fx) * ($s / 10.0)))
        $cy=[int]([Math]::Round($fy + ($ty - $fy) * ($s / 10.0)))
        [N]::MoveCursor($cx,$cy); Start-Sleep -Milliseconds 12
      }
      Start-Sleep -Milliseconds 20; [N]::MouseButton(0x0004)
      return @{}
    }
    'mouse_scroll' { [N]::MoveCursor([int]$r.x,[int]$r.y); [N]::Wheel([int]$r.amount); return @{} }
    'key_press' { TapKey $r.key; return @{} }
    'hotkey' { Combo @($r.keys); return @{} }
    'key_hold' {
      $vks=@(); foreach($n in @($r.keys)){ $vks+=(KeyOf $n) }
      $ms=[int]$r.ms; if($ms -lt 20){ $ms=20 }; if($ms -gt 10000){ $ms=10000 }
      try { foreach($vk in $vks){ [N]::KeyEvent($vk,$false,(IsExtendedVk $vk)) }; Start-Sleep -Milliseconds $ms }
      finally { for($i=$vks.Count-1;$i -ge 0;$i--){ [N]::KeyEvent($vks[$i],$true,(IsExtendedVk $vks[$i])) } }
      return @{}
    }
    'type_text' { TypeUnicode $r.text; return @{} }
    'focus_window' {
      $h=[IntPtr]::new([long]$r.window)
      if([N]::IsIconic($h)){ [void][N]::ShowWindow($h,9) }
      [void][N]::SetForegroundWindow($h)
      $f=[N]::Foreground()
      if($null -eq $f -or $f.H -ne [long]$r.window){
        [N]::KeyEvent(0x12,$false,$false); Start-Sleep -Milliseconds 10; [N]::KeyEvent(0x12,$true,$false)
        [void][N]::SetForegroundWindow($h)
        Start-Sleep -Milliseconds 30
        $f=[N]::Foreground()
      }
      return @{ok=($null -ne $f -and $f.H -eq [long]$r.window)}
    }
    'move_resize_window' { [void][N]::SetWindowPos([IntPtr]::new([long]$r.window),[IntPtr]::Zero,[int]$r.x,[int]$r.y,[int]$r.w,[int]$r.h,0x0210); return @{} }
    'minimize_window' { [void][N]::ShowWindow([IntPtr]::new([long]$r.window),6); return @{} }
    'maximize_window' { [void][N]::ShowWindow([IntPtr]::new([long]$r.window),3); return @{} }
    'close_window' { [void][N]::PostMessage([IntPtr]::new([long]$r.window),0x0010,[IntPtr]::Zero,[IntPtr]::Zero); return @{} }
    'ui_invoke' {
      $el=$script:elements[[string]$r.element]
      if($null -eq $el){ throw 'unknown element: re-run ui_tree' }
      $pat=$null
      if($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$pat)){ $pat.Invoke(); return @{invoked=$true} }
      if($el.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern,[ref]$pat)){ $pat.Toggle(); return @{invoked=$true;toggled=$true} }
      if($el.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern,[ref]$pat)){ $pat.Select(); return @{invoked=$true;selected=$true} }
      throw 'element supports no Invoke, Toggle or Select'
    }
    'ui_set_text' {
      $el=$script:elements[[string]$r.element]
      if($null -eq $el){ throw 'unknown element: re-run ui_tree' }
      $pat=$null
      if($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern,[ref]$pat)){ $pat.SetValue([string]$r.text); return @{set=$true} }
      throw 'element has no text value (ValuePattern)'
    }
    default { throw ('unknown operation: '+$r.op) }
  }
}
while($true){
  $line=[Console]::In.ReadLine()
  if($null -eq $line){ break }
  $line=$line.Trim(); if($line -eq ''){ continue }
  $id=0
  try {
    $req=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line)) | ConvertFrom-Json
    $id=$req.id
    $out=@{id=$id; ok=$true; data=(Do-Op $req)}
  } catch { $out=@{id=$id; ok=$false; error=([string]$_.Exception.Message)} }
  $json=$out | ConvertTo-Json -Depth 8 -Compress
  [Console]::Out.WriteLine([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json)))
  [Console]::Out.Flush()
}
`;

/** Operations the helper knows. `input_state` and `focused` serve the guards; everything else matches a tool of SCREEN_TOOLS one for one. */
export const HELPER_OPS = [
  'ping', 'list_windows', 'foreground', 'ui_tree', 'ocr', 'input_state', 'focused',
  'mouse_move', 'mouse_click', 'mouse_drag', 'mouse_scroll', 'key_press', 'key_hold', 'hotkey', 'type_text',
  'focus_window', 'move_resize_window', 'minimize_window', 'maximize_window', 'close_window', 'ui_invoke', 'ui_set_text',
] as const;
