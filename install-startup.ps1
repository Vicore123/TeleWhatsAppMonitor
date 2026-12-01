$ErrorActionPreference = "Stop"
$project = $PSScriptRoot
$startup = [Environment]::GetFolderPath("Startup")
$startupShortcutPath = Join-Path $startup "TelegramWhatsAppMonitor.lnk"
$desktop = [Environment]::GetFolderPath("Desktop")
$shortcutPath = Join-Path $desktop "TelegramWhatsAppMonitor.lnk"
$trayScriptPath = Join-Path $project "tray-controller.ps1"
$launcherPath = Join-Path $project "start-tray.vbs"
$powershell = (Get-Command powershell.exe).Source
$wscript = (Get-Command wscript.exe).Source
$controllerCommand = '"' + $powershell + '" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $trayScriptPath + '"'
$launcher = 'Set shell = CreateObject("WScript.Shell")' + "`r`n" +
  'shell.Run "' + $controllerCommand.Replace('"','""') + '", 0, False'
Set-Content -Path $launcherPath -Value $launcher -Encoding ASCII

$arguments = '//B //Nologo "' + $launcherPath + '"'
$shell = New-Object -ComObject WScript.Shell

foreach ($path in @($startupShortcutPath, $shortcutPath)) {
  $shortcut = $shell.CreateShortcut($path)
  $shortcut.TargetPath = $wscript
  $shortcut.Arguments = $arguments
  $shortcut.WorkingDirectory = $project
  $shortcut.Save()
}

$legacyVbsPath = Join-Path $startup "TelegramWhatsAppMonitor.vbs"
if (Test-Path -LiteralPath $legacyVbsPath) {
  Remove-Item -LiteralPath $legacyVbsPath -Force
}

$legacyLauncherPath = Join-Path $project "start-background.vbs"
if (Test-Path -LiteralPath $legacyLauncherPath) {
  Remove-Item -LiteralPath $legacyLauncherPath -Force
}

Write-Host "Inicialização automática configurada: $startupShortcutPath"
Write-Host "Atalho criado na Área de Trabalho: $shortcutPath"
Write-Host "Ao iniciar, o aplicativo exibirá o ícone de controle na bandeja do sistema."