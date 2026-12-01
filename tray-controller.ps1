$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$script:trayMutex = [System.Threading.Mutex]::new($false, "Local\TelegramWhatsAppMonitorTray")
try {
  $mutexOwned = $script:trayMutex.WaitOne(0, $false)
} catch [System.Threading.AbandonedMutexException] {
  $mutexOwned = $true
}
if (-not $mutexOwned) {
  $script:trayMutex.Dispose()
  exit
}

$project = $PSScriptRoot
$serverPath = Join-Path $project "server.js"
$nodePath = (Get-Command node.exe -ErrorAction Stop).Source
$script:monitorProcess = $null
$script:stopRequested = $false
$script:exitWhenStopped = $false
$script:trayIcon = New-Object System.Windows.Forms.NotifyIcon
$script:form = New-Object System.Windows.Forms.Form

function Set-MonitorStatus {
  $running = $script:monitorProcess -and -not $script:monitorProcess.HasExited
  $script:startItem.Enabled = -not $running
  $script:stopItem.Enabled = $running -and -not $script:stopRequested
  $script:trayIcon.Text = if ($running) {
    "TelegramWhatsAppMonitor - em execução"
  } else {
    "TelegramWhatsAppMonitor - parado"
  }
}

function Start-Monitor {
  if ($script:monitorProcess -and -not $script:monitorProcess.HasExited) {
    return
  }

  try {
    $startInfo = New-Object System.Diagnostics.ProcessStartInfo
    $startInfo.FileName = $nodePath
    $startInfo.Arguments = '"' + $serverPath + '"'
    $startInfo.WorkingDirectory = $project
    $startInfo.UseShellExecute = $false
    $startInfo.CreateNoWindow = $true
    $startInfo.RedirectStandardInput = $true
    $startInfo.EnvironmentVariables["TWM_TRAY_CONTROL"] = "1"

    $script:monitorProcess = [System.Diagnostics.Process]::Start($startInfo)
    $script:stopRequested = $false
    Set-MonitorStatus
  } catch {
    [System.Windows.Forms.MessageBox]::Show(
      "Não foi possível iniciar o monitor:`r`n$($_.Exception.Message)",
      "TelegramWhatsAppMonitor",
      [System.Windows.Forms.MessageBoxButtons]::OK,
      [System.Windows.Forms.MessageBoxIcon]::Error
    ) | Out-Null
  }
}

function Stop-Monitor {
  if (-not $script:monitorProcess -or $script:monitorProcess.HasExited) {
    return
  }

  try {
    $script:stopRequested = $true
    $script:monitorProcess.StandardInput.WriteLine("stop")
    $script:monitorProcess.StandardInput.Flush()
    Set-MonitorStatus
  } catch {
    $script:stopRequested = $false
    [System.Windows.Forms.MessageBox]::Show(
      "Não foi possível solicitar o encerramento do monitor:`r`n$($_.Exception.Message)",
      "TelegramWhatsAppMonitor",
      [System.Windows.Forms.MessageBoxButtons]::OK,
      [System.Windows.Forms.MessageBoxIcon]::Error
    ) | Out-Null
  }
}

function Open-Dashboard {
  Start-Process "http://127.0.0.1:3000"
}

$script:contextMenu = New-Object System.Windows.Forms.ContextMenuStrip
$script:openItem = New-Object System.Windows.Forms.ToolStripMenuItem("Abrir painel")
$script:startItem = New-Object System.Windows.Forms.ToolStripMenuItem("Iniciar monitor")
$script:stopItem = New-Object System.Windows.Forms.ToolStripMenuItem("Parar monitor")
$script:exitItem = New-Object System.Windows.Forms.ToolStripMenuItem("Encerrar aplicativo")

[void]$script:contextMenu.Items.Add($script:openItem)
[void]$script:contextMenu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
[void]$script:contextMenu.Items.Add($script:startItem)
[void]$script:contextMenu.Items.Add($script:stopItem)
[void]$script:contextMenu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
[void]$script:contextMenu.Items.Add($script:exitItem)

$script:trayIcon.Icon = [System.Drawing.SystemIcons]::Application
$script:trayIcon.ContextMenuStrip = $script:contextMenu
$script:trayIcon.Visible = $true
$script:trayIcon.add_DoubleClick({ Open-Dashboard })
$script:openItem.add_Click({ Open-Dashboard })
$script:startItem.add_Click({ Start-Monitor })
$script:stopItem.add_Click({ Stop-Monitor })
$script:exitItem.add_Click({
  if ($script:monitorProcess -and -not $script:monitorProcess.HasExited) {
    $script:exitWhenStopped = $true
    Stop-Monitor
  } else {
    $script:form.Close()
  }
})

$script:form.ShowInTaskbar = $false
$script:form.WindowState = [System.Windows.Forms.FormWindowState]::Minimized
$script:form.add_Shown({ $script:form.Hide() })
$script:form.add_FormClosed({
  $script:timer.Stop()
  $script:trayIcon.Visible = $false
  $script:trayIcon.Dispose()
  $script:trayMutex.ReleaseMutex()
  $script:trayMutex.Dispose()
  if ($script:monitorProcess) {
    $script:monitorProcess.Dispose()
  }
})

$script:timer = New-Object System.Windows.Forms.Timer
$script:timer.Interval = 1000
$script:timer.add_Tick({
  if ($script:monitorProcess -and $script:monitorProcess.HasExited) {
    $exitCode = $script:monitorProcess.ExitCode
    $script:monitorProcess.Dispose()
    $script:monitorProcess = $null
    $script:stopRequested = $false
    Set-MonitorStatus

    if ($script:exitWhenStopped) {
      $script:form.Close()
      return
    }

    if ($exitCode -eq 0) {
      $script:trayIcon.ShowBalloonTip(
        3000,
        "TelegramWhatsAppMonitor",
        "O monitor foi encerrado.",
        [System.Windows.Forms.ToolTipIcon]::Info
      )
    } else {
      $script:trayIcon.ShowBalloonTip(
        5000,
        "TelegramWhatsAppMonitor",
        "O monitor encerrou com erro. Consulte data\monitor.log.",
        [System.Windows.Forms.ToolTipIcon]::Error
      )
    }
  }
})
$script:timer.Start()

Set-MonitorStatus
Start-Monitor
[System.Windows.Forms.Application]::Run($script:form)
