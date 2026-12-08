# bsk fill 重试循环
param(
  [string]$PlaceholderPattern,
  [string]$Value,
  [int]$MaxTries = 6,
  [string]$Session = 'npak'
)
for ($i = 1; $i -le $MaxTries; $i++) {
  $out = bsk cooperate sync --session $Session --settle 2>&1 | Out-String
  $cid = [regex]::Match($out, '"context_id":\s*"([^"]+)"').Groups[1].Value
  $m = [regex]::Match($out, '@e(\d+) textbox \\"?[^"\\]*' + [regex]::Escape($PlaceholderPattern))
  if (-not $m.Success) { $m = [regex]::Match($out, '@e(\d+) (textbox|searchbox|combobox) [^"\\]*' + [regex]::Escape($PlaceholderPattern)) }
  if (-not $m.Success) { Write-Host "try${i}: no textbox for $PlaceholderPattern"; Start-Sleep -Milliseconds 800; continue }
  $r = '@e' + $m.Groups[1].Value
  $res = bsk fill --ref $r --value $Value --session $Session --context $cid 2>&1 | Out-String
  if ($res -match 'fill ok|ok') { Write-Host "try${i}: FILL OK $r"; exit 0 }
  else { Write-Host "try${i}: fail $r -> $($res.Trim().Split("`n")[0])"; Start-Sleep -Milliseconds 600 }
}
exit 1
