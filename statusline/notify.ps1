# J.A.R.V.I.S. Vitals - Windows toast notification (prompt cache expiry warning)
# Usage: powershell.exe -NoProfile -ExecutionPolicy Bypass -File notify.ps1 -Title T -Message M
# Runs on Windows PowerShell 5.1 (WinRT toast API). Kept ASCII-only: the text arrives as arguments.
param(
  [Parameter(Mandatory = $true)][string]$Title,
  [Parameter(Mandatory = $true)][string]$Message
)

$ErrorActionPreference = 'Stop'
try {
  [void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
  [void][Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]

  $t = [System.Security.SecurityElement]::Escape($Title)
  $m = [System.Security.SecurityElement]::Escape($Message)
  $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
  $xml.LoadXml("<toast><visual><binding template='ToastGeneric'><text>$t</text><text>$m</text></binding></visual><audio src='ms-winsoundevent:Notification.Reminder'/></toast>")

  # Registered AppUserModelID of Windows PowerShell, so the toast shows without a custom app registration.
  $appId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
  [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show((New-Object Windows.UI.Notifications.ToastNotification $xml))
  exit 0
} catch {
  exit 1
}
