# Create desktop shortcut for Chrome Heart (one-off deploy helper)
Get-Item C:\ChromeHeart\ChromeHeart.exe | Select-Object Length, LastWriteTime
$ws = New-Object -ComObject WScript.Shell
$desk = [Environment]::GetFolderPath('Desktop')
$sc = $ws.CreateShortcut("$desk\Chrome Heart.lnk")
$sc.TargetPath = 'C:\ChromeHeart\ChromeHeart.exe'
$sc.WorkingDirectory = 'C:\ChromeHeart'
$sc.IconLocation = 'C:\ChromeHeart\ChromeHeart.exe,0'
$sc.Description = 'Chrome Heart'
$sc.Save()
Get-Item "$desk\Chrome Heart.lnk" | Select-Object Name, Length
explorer.exe 'C:\ChromeHeart\ChromeHeart.exe'
