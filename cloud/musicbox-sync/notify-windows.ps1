param(
    [ValidateRange(0,10000)][int]$Published = 0,
    [ValidateRange(0,10000)][int]$Review = 0,
    [switch]$CheckOnly
)
$ErrorActionPreference = 'Stop'
if (-not [Environment]::UserInteractive) { exit 2 }
if (-not $CheckOnly -and ($Published + $Review -eq 0)) { exit 0 }

# Use the installed app's Start entry, or Windows PowerShell when no PWA exists.
# Discover a registered identity locally; never change notification settings.
$apps = Get-StartApps
$entry = $apps | Where-Object { $_.Name -eq 'Music Box' } | Select-Object -First 1
if (-not $entry) {
    $entry = $apps | Where-Object { $_.AppID -like '*WindowsPowerShell*v1.0*powershell.exe' } | Select-Object -First 1
}
if (-not $entry) { exit 3 }
$manager = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType=WindowsRuntime]
$notifier = $manager::CreateToastNotifier($entry.AppID)
if ($notifier.Setting.ToString() -ne 'Enabled') { exit 4 }
if ($CheckOnly) { exit 0 }

$message = "Brani pubblicati: $Published. Da rivedere: $Review."
$xml = [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType=WindowsRuntime]::new()
$xml.LoadXml('<toast><visual><binding template="ToastGeneric"><text>Music Box: lavoro terminato</text><text/></binding></visual><audio silent="true"/></toast>')
[void]$xml.GetElementsByTagName('text').Item(1).AppendChild($xml.CreateTextNode($message))
$toast = [Windows.UI.Notifications.ToastNotification, Windows.UI.Notifications, ContentType=WindowsRuntime]::new($xml)
$toast.Tag = 'musicbox'
$toast.ExpirationTime = [DateTimeOffset]::Now.AddHours(12)
$notifier.Show($toast)
