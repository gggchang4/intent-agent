# Use the local public metadata archive. Text, tasks and input strings never enter the benchmark.
$ErrorActionPreference = 'Stop'
$zipPath = Join-Path $PSScriptRoot 'cache/capability/act2/amex-instruction.zip'
if ((Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash -ne
    '673d89f1fee1b3be6ec8c3c380e24768265c04f0ece87d852ff185b05daa585a') {
    throw 'Unexpected AMEX archive'
}
$cache = Join-Path $PSScriptRoot 'cache/trajectory-v10'
$null = New-Item -ItemType Directory -Force -Path $cache
$archive = [IO.Compression.ZipFile]::OpenRead($zipPath)
$writer = [IO.StreamWriter]::new((Join-Path $cache 'amex-steps.jsonl'), $false)
try {
    foreach ($entry in $archive.Entries) {
        if (!$entry.FullName.EndsWith('.json')) { continue }
        $reader = [IO.StreamReader]::new($entry.Open())
        try { $doc = $reader.ReadToEnd() | ConvertFrom-Json -Depth 12 } finally { $reader.Dispose() }
        $steps = foreach ($s in $doc.steps) {
            $zone = $null
            if ($s.action -in 'TAP','SWIPE' -and $s.device_dim[0] -gt 0 -and $s.device_dim[1] -gt 0) {
                $x = [Math]::Clamp([int][Math]::Floor(3 * $s.touch_coord[0] / $s.device_dim[0]), 0, 2)
                $y = [Math]::Clamp([int][Math]::Floor(3 * $s.touch_coord[1] / $s.device_dim[1]), 0, 2)
                $zone = @('top','middle','bottom')[$y] + '-' + @('left','center','right')[$x]
            }
            @{ image = $s.image_path; app = $s.package_name; action = $s.action; zone = $zone }
        }
        $writer.WriteLine((ConvertTo-Json -InputObject @($steps) -Compress -Depth 5))
    }
} finally {
    $writer.Dispose()
    $archive.Dispose()
}
