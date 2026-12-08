# bsk 点击重试循环：页面 2s 一变，靠 sync->click 快速衔接抓窗口
param(
  [string]$Pattern,
  [int]$MaxTries = 6,
  [string]$Session = 'npak'
)
for ($i = 1; $i -le $MaxTries; $i++) {
  $out = bsk cooperate sync --session $Session --settle 2>&1 | Out-String
  $cid = [regex]::Match($out, '"context_id":\s*"([^"]+)"').Groups[1].Value
  $m = [regex]::Match($out, '@e(\d+) button \\"?[^"\\]*' + [regex]::Escape($Pattern))
  if (-not $m.Success) { Write-Host "try${i}: no ref for $Pattern"; Start-Sleep -Milliseconds 800; continue }
  $r = '@e' + $m.Groups[1].Value
  $res = bsk click --ref $r --session $Session --context $cid 2>&1 | Out-String
  if ($res -match 'click ok') { Write-Host "try${i}: OK $r"; exit 0 }
  else { Write-Host "try${i}: fail $r -> $($res.Trim().Split("`n")[0])"; Start-Sleep -Milliseconds 600 }
}
exit 1
