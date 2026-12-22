<#
  Проверка перед подключением Roblox Studio к Magnus. Этот скрипт ТОЛЬКО ПРОВЕРЯЕТ и печатает инструкцию.
  Он ничего не скачивает, ничего не устанавливает, ничего не меняет и не запускает Studio и сервер.

  Что проверяет:
    1. установлена ли Roblox Studio (по папке %LOCALAPPDATA%\Roblox\Versions);
    2. есть ли файл %LOCALAPPDATA%\Roblox\mcp.bat, который по документации Roblox запускает встроенный MCP-сервер
       (https://create.roblox.com/docs/studio/mcp: команда cmd.exe с аргументами /c и этим путём, обмен по stdio).

  Запуск (вручную, когда будете готовы):
    powershell -File scripts\setup-roblox-mcp.ps1
#>
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'

$local = $env:LOCALAPPDATA
if (-not $local) {
    Write-Host 'Не найдена переменная LOCALAPPDATA. Дальше проверять нечего.' -ForegroundColor Red
    exit 1
}

$robloxDir = Join-Path $local 'Roblox'
$versions  = Join-Path $robloxDir 'Versions'
$bat       = Join-Path $robloxDir 'mcp.bat'

Write-Host ''
Write-Host '=== Проверка Roblox Studio для Magnus (ничего не меняется) ===' -ForegroundColor Cyan

$studioFound = $false
if (Test-Path -LiteralPath $versions) {
    $studio = Get-ChildItem -LiteralPath $versions -Directory -ErrorAction SilentlyContinue |
        Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'RobloxStudioBeta.exe') } |
        Select-Object -First 1
    if ($studio) {
        $studioFound = $true
        Write-Host ('[ок]  Roblox Studio найдена: ' + $studio.FullName)
    }
}
if (-not $studioFound) {
    Write-Host '[нет] Roblox Studio не найдена в папке Versions. Установите её с официального сайта roblox.com и один раз откройте.' -ForegroundColor Yellow
}

$batFound = Test-Path -LiteralPath $bat -PathType Leaf
if ($batFound) {
    Write-Host ('[ок]  mcp.bat найден: ' + $bat)
    Write-Host '      Magnus запустит его командой: cmd.exe /c <этот путь> (без оболочки-посредника, по протоколу stdio).'
} else {
    Write-Host ('[нет] mcp.bat не найден: ' + $bat) -ForegroundColor Yellow
    Write-Host '      Обновите Studio до последней версии и откройте её; файл появляется вместе со встроенным сервером.'
}

Write-Host ''
Write-Host '=== Что делать вам, по шагам ===' -ForegroundColor Cyan
Write-Host @'
1. Заведите ОТДЕЛЬНЫЙ тестовый аккаунт Roblox и войдите в Studio под ним. Основной аккаунт для этого не используйте.
2. Создайте пустой тестовый place (или сделайте копию) и откройте именно его. Основной проект не открывайте.
3. В Studio: Assistant -> ... -> Manage MCP Servers -> включите «Enable Studio as MCP server».
   Это делаете вы сами; Magnus этого не делает и не пытается. Зелёный индикатор покажет число подключённых клиентов.
4. В Magnus: «Инструменты (MCP)» -> «Roblox Studio (официальный)» -> «Добавить». Сервер останется ВЫКЛЮЧЕННЫМ.
5. Включите сервер, нажмите «Проверить подключение», затем «Показать подключённые Studio», выберите нужную и сохраните её studio_id.
6. Для первой проверки оставьте включёнными только инструменты чтения (так по умолчанию). Запись, выполнение кода и ввод включайте
   потом, по одному, и только когда вы готовы нажимать «Разрешить» в окне одобрения на каждый вызов.
7. Чтобы всё отключить: выключите сервер в Magnus и выключите «Enable Studio as MCP server» в Studio.
'@
Write-Host 'Подробности и откат: docs\ROBLOX-MCP.md' -ForegroundColor Cyan
Write-Host ''

if ($studioFound -and $batFound) { exit 0 } else { exit 2 }
