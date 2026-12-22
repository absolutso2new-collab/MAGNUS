<#
  Подготовка локального распознавания речи для Magnus (whisper.cpp). Этот скрипт НИЧЕГО НЕ СКАЧИВАЕТ.

  Вы сами скачиваете два файла со страниц проекта whisper.cpp (адреса в docs\INSTALL.md, раздел «Голос»), берёте с этих же
  страниц их контрольные суммы SHA-256 и передаёте скрипту. Скрипт сверяет сумму ДО распаковки и копирования; если сумма
  не совпала, он останавливается и ничего не копирует. Скрипт не хранит собственных «известных» сумм: проверить их без
  скачивания нельзя, а придуманная сумма хуже её отсутствия.

  Что нужно:
    1. архив с программой для Windows x64 (whisper-bin-x64.zip из релиза whisper.cpp), внутри должен быть whisper-cli.exe
    2. файл модели ggml-base.bin (многоязычная, около 140 МБ; русский понимает)

  Куда кладёт: <папка данных Magnus>\tools\whisper
    установленная версия:  %APPDATA%\Magnus
    версия для разработки: папка проекта (параметр -Dev)

  Пример:
    powershell -ExecutionPolicy Bypass -File scripts\setup-voice.ps1 `
      -ZipPath C:\Users\<вы>\Downloads\whisper-bin-x64.zip -ZipSha256 <сумма со страницы релиза> `
      -ModelPath C:\Users\<вы>\Downloads\ggml-base.bin -ModelSha256 <сумма со страницы модели>

  Проверка уже установленного без копирования: -VerifyOnly (достаточно -Dev или без него)
#>
[CmdletBinding()]
param(
    [string]$ZipPath,
    [string]$ZipSha256,
    [string]$ModelPath,
    [string]$ModelSha256,
    [switch]$Dev,
    [switch]$VerifyOnly
)

$ErrorActionPreference = 'Stop'
$ModelName = 'ggml-base.bin'

$dataRoot = if ($Dev) { (Resolve-Path (Join-Path $PSScriptRoot '..')).Path } else { Join-Path $env:APPDATA 'Magnus' }
$target = Join-Path $dataRoot 'tools\whisper'

function Get-Sha256Text([string]$file) { return (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() }

function Assert-Hash([string]$file, [string]$expected, [string]$label) {
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "$label : файл не найден: $file" }
    if ((Get-Item -LiteralPath $file).Length -lt 1024) { throw "$label : файл слишком мал, это не то, что нужно" }
    $expectedClean = ($expected -replace '\s', '').ToLowerInvariant()
    if ($expectedClean -notmatch '^[0-9a-f]{64}$') { throw "$label : контрольная сумма должна быть 64 шестнадцатеричных символа (SHA-256) со страницы загрузки" }
    $actual = Get-Sha256Text $file
    Write-Host "$label : SHA-256 файла   $actual"
    Write-Host "$label : SHA-256 ожидалась $expectedClean"
    if ($actual -ne $expectedClean) { throw "$label : контрольная сумма НЕ совпала. Файл не используется. Скачайте заново с официальной страницы." }
    Write-Host "$label : сумма совпала." -ForegroundColor Green
}

Write-Host "=== Локальный голосовой ввод Magnus ===" -ForegroundColor Cyan
Write-Host "Папка назначения: $target"

if ($VerifyOnly) {
    $exe = Join-Path $target 'whisper-cli.exe'
    $model = Join-Path $target $ModelName
    foreach ($f in @($exe, $model)) {
        if (Test-Path -LiteralPath $f) { Write-Host "есть: $f  SHA-256 $(Get-Sha256Text $f)" } else { Write-Host "НЕТ:  $f" -ForegroundColor Yellow }
    }
    return
}

if (-not $ZipPath -or -not $ZipSha256 -or -not $ModelPath -or -not $ModelSha256) {
    throw 'Нужны все четыре параметра: -ZipPath -ZipSha256 -ModelPath -ModelSha256 (см. описание в начале скрипта и docs\INSTALL.md).'
}

Assert-Hash $ZipPath $ZipSha256 'Архив whisper.cpp'
Assert-Hash $ModelPath $ModelSha256 'Модель'

$temp = Join-Path ([System.IO.Path]::GetTempPath()) ("magnus-voice-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $temp | Out-Null
try {
    Expand-Archive -LiteralPath $ZipPath -DestinationPath $temp -Force
    # ничего за пределами временной папки (защита от архива с путями «..»)
    $tempFull = (Resolve-Path $temp).Path
    foreach ($item in Get-ChildItem -LiteralPath $temp -Recurse -Force) {
        if (-not $item.FullName.StartsWith($tempFull, [System.StringComparison]::OrdinalIgnoreCase)) { throw 'Архив содержит путь за пределами папки распаковки. Остановлено.' }
    }
    $cli = Get-ChildItem -LiteralPath $temp -Recurse -Filter 'whisper-cli.exe' -File | Select-Object -First 1
    if (-not $cli) { throw 'В архиве нет whisper-cli.exe. Нужен whisper-bin-x64.zip из релиза whisper.cpp.' }

    New-Item -ItemType Directory -Path $target -Force | Out-Null
    # только нужная программа и её библиотеки (dll); остальные программы из архива не копируются
    Get-ChildItem -LiteralPath $cli.DirectoryName -File | Where-Object { $_.Name -eq 'whisper-cli.exe' -or $_.Extension -eq '.dll' } | ForEach-Object { Copy-Item -LiteralPath $_.FullName -Destination $target -Force }
    Copy-Item -LiteralPath $ModelPath -Destination (Join-Path $target $ModelName) -Force
}
finally {
    Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Host "Готово. Установлено в $target" -ForegroundColor Green
Write-Host "Дальше: перезапустите Magnus. Локальная модель нужна для режима «Приватно» и как запасная; облачное распознавание включается в Настройках."
