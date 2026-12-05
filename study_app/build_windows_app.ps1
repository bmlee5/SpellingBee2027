param(
    [switch]$SkipVenvSetup
)

$ErrorActionPreference = "Stop"

$StudyRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $StudyRoot

$VenvDir = Join-Path $StudyRoot ".venv"
$VenvPython = Join-Path $VenvDir "Scripts\python.exe"
$VenvPyInstaller = Join-Path $VenvDir "Scripts\pyinstaller.exe"

if (-not $SkipVenvSetup) {
    if (-not (Test-Path $VenvPython)) {
        $BasePython = Join-Path $env:LOCALAPPDATA "Programs\Python\Python312\python.exe"
        if (-not (Test-Path $BasePython)) {
            $BasePython = (Get-Command python -ErrorAction Stop).Source
        }
        Write-Host "Creating isolated venv at $VenvDir using $BasePython..."
        & $BasePython -m venv $VenvDir
        if ($LASTEXITCODE -ne 0) { throw "Failed to create venv" }
    }

    Write-Host "Installing requirements into $VenvDir..."
    & $VenvPython -m pip install --upgrade pip
    if ($LASTEXITCODE -ne 0) { throw "pip upgrade failed" }
    & $VenvPython -m pip install -r (Join-Path $StudyRoot "requirements.txt")
    if ($LASTEXITCODE -ne 0) { throw "pip install failed" }
}

Write-Host "Preparing study_app\data..."
& $VenvPython (Join-Path $StudyRoot "scripts\prepare_data.py")
if ($LASTEXITCODE -ne 0) { throw "prepare_data.py failed" }

Write-Host "Building SpellingBee2027Study.exe with PyInstaller..."
& $VenvPyInstaller `
    --noconfirm `
    --clean `
    --onedir `
    --windowed `
    --name SpellingBee2027Study `
    --add-data "app/static;app/static" `
    --collect-data webview `
    --collect-all clr_loader `
    --collect-all pythonnet `
    --hidden-import uvicorn.logging `
    --hidden-import uvicorn.loops.auto `
    --hidden-import uvicorn.protocols.http.auto `
    --hidden-import uvicorn.protocols.http.h11_impl `
    --hidden-import uvicorn.lifespan.on `
    desktop.py
if ($LASTEXITCODE -ne 0) { throw "PyInstaller build failed" }

$DistAppDir = Join-Path $StudyRoot "dist\SpellingBee2027Study"
$DistDataDir = Join-Path $DistAppDir "data"
if (Test-Path $DistDataDir) {
    Remove-Item $DistDataDir -Recurse -Force
}
New-Item -ItemType Directory -Path $DistDataDir | Out-Null

Write-Host "Copying data directory to $DistDataDir..."
Copy-Item (Join-Path $StudyRoot "data\spelling_bee_study.db") (Join-Path $DistDataDir "spelling_bee_study.db")
if (Test-Path (Join-Path $StudyRoot "data\config.json")) {
    Copy-Item (Join-Path $StudyRoot "data\config.json") (Join-Path $DistDataDir "config.json")
}
if (Test-Path (Join-Path $StudyRoot "data\audio_cache")) {
    Copy-Item (Join-Path $StudyRoot "data\audio_cache") (Join-Path $DistDataDir "audio_cache") -Recurse
}

$ReadmeText = @"
Spelling Bee 2027 - Study Companion (Windows Desktop App)
==========================================================

How to Run on Your Windows PC
-----------------------------
1. Extract the entire SpellingBee2027Study folder (keep SpellingBee2027Study.exe
   together with _internal\ and data\). Do NOT move the .exe out of this folder.
2. Double-click SpellingBee2027Study.exe to open the app.
   - No Python installation is required.
   - The first time you open it on a new PC, Windows SmartScreen may show
     "Windows protected your PC". Click "More info" -> "Run anyway".
3. Your daughter's Reviewed checkmarks, study notes, starred words, and
   Merriam-Webster audio cache are saved automatically inside the data\ folder.

Tips
----
- You can create a Desktop shortcut to SpellingBee2027Study.exe for easy access.
- Use Progress -> Export to Excel (.xlsx) or Settings -> Backup anytime to save a copy.

Updating Later (Keeping Progress)
---------------------------------
1. Close SpellingBee2027Study.exe if it is running.
2. Extract SpellingBee2027Study_UpdateOnly.zip into the parent folder that contains
   SpellingBee2027Study\ and choose "Replace files in the destination".
   It updates SpellingBee2027Study.exe, _internal\, and README.txt without touching data\.
"@
Set-Content -Path (Join-Path $DistAppDir "README.txt") -Value $ReadmeText -Encoding UTF8

$ZipPath = Join-Path $StudyRoot "dist\SpellingBee2027Study.zip"
if (Test-Path $ZipPath) {
    Remove-Item $ZipPath -Force
}
Write-Host "Creating portable zip archive at $ZipPath..."
Compress-Archive -Path $DistAppDir -DestinationPath $ZipPath -Force

$UpdateStageParent = Join-Path $StudyRoot "build\update_stage"
$UpdateStageDir = Join-Path $UpdateStageParent "SpellingBee2027Study"
if (Test-Path $UpdateStageParent) {
    Remove-Item $UpdateStageParent -Recurse -Force
}
New-Item -ItemType Directory -Path $UpdateStageDir | Out-Null
Copy-Item (Join-Path $DistAppDir "SpellingBee2027Study.exe") (Join-Path $UpdateStageDir "SpellingBee2027Study.exe")
Copy-Item (Join-Path $DistAppDir "_internal") (Join-Path $UpdateStageDir "_internal") -Recurse
Copy-Item (Join-Path $DistAppDir "README.txt") (Join-Path $UpdateStageDir "README.txt")

$UpdateZipPath = Join-Path $StudyRoot "dist\SpellingBee2027Study_UpdateOnly.zip"
if (Test-Path $UpdateZipPath) {
    Remove-Item $UpdateZipPath -Force
}
Write-Host "Creating update-only zip archive at $UpdateZipPath..."
Compress-Archive -Path $UpdateStageDir -DestinationPath $UpdateZipPath -Force
Remove-Item $UpdateStageParent -Recurse -Force

Write-Host "Build complete!"
Write-Host "  Folder:          $DistAppDir"
Write-Host "  Full Zip:        $ZipPath"
Write-Host "  Update-Only Zip: $UpdateZipPath"
