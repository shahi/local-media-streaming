# Installs what Local Media Streaming needs and puts a shortcut on the desktop. Safe to run again.
$here = Split-Path -Parent $MyInvocation.MyCommand.Path

function Update-Path {
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
}
function Install-Tool($command, $id, $name) {
  Update-Path
  if (Get-Command $command -ErrorAction SilentlyContinue) { Write-Host "[ok] $name is already installed"; return }
  Write-Host "Installing $name..."
  winget install --id $id -e --accept-source-agreements --accept-package-agreements
  Update-Path
}

if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
  Write-Host 'winget was not found. Install "App Installer" from the Microsoft Store, then run Setup again.'
  exit 1
}

Install-Tool 'node' 'OpenJS.NodeJS.LTS' 'Node.js'
Install-Tool 'ffmpeg' 'Gyan.FFmpeg' 'FFmpeg'

Write-Host ''
Write-Host 'Optional: Python and ffsubsync line up downloaded subtitles with the sound of the film.'
if ((Read-Host 'Install them? (Y/n)') -notmatch '^[nN]') {
  Install-Tool 'py' 'Python.Python.3.12' 'Python'
  Update-Path
  if (Get-Command py -ErrorAction SilentlyContinue) { py -m pip install --user ffsubsync }
  else { python -m pip install --user ffsubsync }
  if ($LASTEXITCODE -ne 0) { Write-Host 'ffsubsync could not be installed. Films still play; downloaded subtitles are just not re-timed.' }
}

$shell = New-Object -ComObject WScript.Shell
$link = $shell.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Desktop')) 'Local Media Streaming.lnk'))
$link.TargetPath = 'wscript.exe'
$link.Arguments = '"' + (Join-Path $here 'Local Media Streaming.vbs') + '"'
$link.WorkingDirectory = $here
$link.IconLocation = (Join-Path $here 'public\icon.ico')
$link.Save()

Write-Host ''
Write-Host 'Done. Double-click "Local Media Streaming" on the desktop.'
