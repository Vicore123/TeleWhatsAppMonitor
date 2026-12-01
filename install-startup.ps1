$ErrorActionPreference = "Stop"
$project = (Get-Location).Path
$node = (Get-Command node).Source
$startup = [Environment]::GetFolderPath("Startup")
$vbsPath = Join-Path $startup "TelegramWhatsAppMonitor.vbs"
$command = 'cmd /c cd /d "' + $project + '" && "' + $node + '" "' + (Join-Path $project "server.js") + '"'
$vbs = 'Set shell = CreateObject("WScript.Shell")' + "`r`n" +
       'shell.Run "' + $command.Replace('"','""') + '", 0, False'
Set-Content -Path $vbsPath -Value $vbs -Encoding ASCII
Write-Host "Inicialização automática configurada: $vbsPath"
Write-Host "O aplicativo será iniciado em segundo plano quando você entrar no Windows."