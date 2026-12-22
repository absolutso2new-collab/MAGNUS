<#
  Подготовка локальной модели зрения Xiaomi-OCR-0 для Magnus (Ollama).
  
  Модель служит «глазами» ассистента: читает экран, окна, документы, чеки и таблицы.
  Основана на архитектуре Qwen3.5-0.8B с проектором зрения (mmproj).
  
  Источник: Ollama Library / registry.ollama.ai (сборка richardyoung/xiaomi-ocr-0:latest).
  Оригинальная модель: https://huggingface.co/xiaomi-research/Xiaomi-OCR-0 (Apache 2.0).
  
  Ожидаемые слои и контрольные суммы SHA-256 (манифест Ollama):
    - Модель:     8bcff7462d79898be2a5eb13450eb2b0b7d2a099e55c894d3ba6fd846d6acf5f (833 592 768 байт)
    - Проектор:   cd6a69a6fd4c36dbc5ca56bd1a5b9cfca3deb2043e645e95b8491e2fc0f29659 (204 987 264 байт)
    - Конфиг:     89d4e1e3c2a7860c3c0c9c04e4858b51f5136f56d638826aff30222f3449db35 (154 байта)
  Общий объём скачивания: ~1,04 ГБ.
  
  Использование:
    powershell -ExecutionPolicy Bypass -File scripts\setup-ocr.ps1
    powershell -ExecutionPolicy Bypass -File scripts\setup-ocr.ps1 -VerifyOnly
#>
[CmdletBinding()]
param(
    [string]$ModelTag = 'richardyoung/xiaomi-ocr-0:latest',
    [switch]$VerifyOnly
)

$ErrorActionPreference = 'Stop'

$ExpectedBlobs = @(
    @{
        Label = 'Модель (веса Qwen3.5-0.8B)';
        Hash = '8bcff7462d79898be2a5eb13450eb2b0b7d2a099e55c894d3ba6fd846d6acf5f';
        MinBytes = 800000000
    },
    @{
        Label = 'Проектор зрения (mmproj-Xiaomi-OCR-0-F16)';
        Hash = 'cd6a69a6fd4c36dbc5ca56bd1a5b9cfca3deb2043e645e95b8491e2fc0f29659';
        MinBytes = 200000000
    }
)

$blobsDir = Join-Path $env:USERPROFILE '.ollama\models\blobs'

function Get-Sha256Text([string]$file) {
    return (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
}

Write-Host "=== Подготовка локальной модели зрения Xiaomi-OCR-0 ===" -ForegroundColor Cyan
Write-Host "Модель: $ModelTag"
Write-Host "Папка blobs Ollama: $blobsDir"

if ($VerifyOnly) {
    Write-Host "Режим проверки установленной модели..."
    $allOk = $true
    foreach ($b in $ExpectedBlobs) {
        $blobPath = Join-Path $blobsDir ("sha256-" + $b.Hash)
        if (Test-Path -LiteralPath $blobPath) {
            $actual = Get-Sha256Text $blobPath
            if ($actual -eq $b.Hash) {
                Write-Host "OK: $($b.Label) (SHA-256 совпал)" -ForegroundColor Green
            } else {
                Write-Host "ОШИБКА: $($b.Label) хэш $actual не совпадает с ожидаемым $($b.Hash)" -ForegroundColor Red
                $allOk = $false
            }
        } else {
            Write-Host "НЕТ: $($b.Label) (файл blob отсутствует)" -ForegroundColor Yellow
            $allOk = $false
        }
    }
    if ($allOk) {
        Write-Host "Модель $ModelTag полностью проверена и готова к работе." -ForegroundColor Green
    } else {
        Write-Host "Модель $ModelTag не установлена или повреждена." -ForegroundColor Red
    }
    return
}

# 1. Проверяем наличие Ollama CLI
$ollamaCmd = Get-Command 'ollama' -ErrorAction SilentlyContinue
if (-not $ollamaCmd) {
    throw "Команда 'ollama' не найдена в PATH. Убедитесь, что Ollama установлена."
}

# 2. Проверяем свободное место на диске C: (нужно не менее 3 ГБ для скачивания и распаковки)
$drive = Get-PSDrive -Name C -ErrorAction SilentlyContinue
if ($drive -and $drive.Free -lt 3GB) {
    throw "Недостаточно свободного места на диске C:. Требуется минимум 3 ГБ, свободно $([math]::Round($drive.Free / 1GB, 1)) ГБ."
}

Write-Host "Свободно на диске C: $([math]::Round($drive.Free / 1GB, 1)) ГБ (достаточно)." -ForegroundColor Green

# 3. Скачиваем модель через Ollama
Write-Host "Запуск скачивания $ModelTag через Ollama..." -ForegroundColor Yellow
& ollama pull $ModelTag
if ($LASTEXITCODE -ne 0) {
    throw "Команда 'ollama pull $ModelTag' завершилась с ошибкой (код $LASTEXITCODE)."
}

# 4. Проверяем контрольные суммы скачанных blobs
Write-Host "Проверка контрольных сумм скачанных слоёв..." -ForegroundColor Cyan
foreach ($b in $ExpectedBlobs) {
    $blobPath = Join-Path $blobsDir ("sha256-" + $b.Hash)
    if (-not (Test-Path -LiteralPath $blobPath)) {
        throw "Не найден файл блоба $($b.Label): $blobPath"
    }
    $actual = Get-Sha256Text $blobPath
    Write-Host "$($b.Label): SHA-256 $actual"
    if ($actual -ne $b.Hash) {
        throw "Контрольная сумма $($b.Label) не совпала! Ожидалось $($b.Hash), получено $actual."
    }
    Write-Host "$($b.Label): сумма совпала." -ForegroundColor Green
}

Write-Host "=== Установка Xiaomi-OCR-0 успешно завершена! ===" -ForegroundColor Green
Write-Host "Модель готова к использованию в Ollama как $ModelTag."
