$ErrorActionPreference = 'Continue'
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo
New-Item -ItemType Directory -Force (Join-Path $repo 'debug') | Out-Null
$log = Join-Path $repo 'debug\serve.log'

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class NovaJob {
  [StructLayout(LayoutKind.Sequential)] struct BASIC { public long a, b; public uint LimitFlags; public UIntPtr c, d; public uint e; public UIntPtr f; public uint g, h; }
  [StructLayout(LayoutKind.Sequential)] struct IO { public ulong a, b, c, d, e, f; }
  [StructLayout(LayoutKind.Sequential)] struct EXTENDED { public BASIC Basic; public IO Io; public UIntPtr i, j, k, l; }
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr a, string n);
  [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr j, int c, ref EXTENDED i, uint n);
  [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr j, IntPtr p);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  public static bool KillChildrenWithMe() {
    IntPtr job = CreateJobObject(IntPtr.Zero, null);
    if (job == IntPtr.Zero) return false;
    EXTENDED info = new EXTENDED();
    info.Basic.LimitFlags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    if (!SetInformationJobObject(job, 9, ref info, (uint)Marshal.SizeOf(typeof(EXTENDED)))) return false;
    return AssignProcessToJobObject(job, GetCurrentProcess()); // the handle stays open until we exit
  }
}
'@
$inJob = [NovaJob]::KillChildrenWithMe()

function Stop-LeftoverService {
  $left = @(Get-CimInstance Win32_Process -Filter "Name = 'cmd.exe'" |
    Where-Object { $_.CommandLine -like '*tsx src/index.ts --serve*' -and $_.CommandLine -like "*$log*" })
  foreach ($p in $left) { taskkill /T /F /PID $p.ProcessId 2>$null | Out-Null }
  if ($left.Count) { Start-Sleep -Seconds 2 }
  return $left.ProcessId -join ', '
}

$left = Stop-LeftoverService
Add-Content -Path $log -Value "$(Get-Date -Format o) wrapper started (service ends with the wrapper: $inJob)"
if ($left) { Add-Content -Path $log -Value "$(Get-Date -Format o) ended leftover service (pid $left)" }

while ($true) {
  Add-Content -Path $log -Value "$(Get-Date -Format o) starting join service"
  cmd /c "npx tsx src/index.ts --serve >> `"$log`" 2>&1"
  Add-Content -Path $log -Value "$(Get-Date -Format o) join service exited with code $LASTEXITCODE; restarting in 15s"
  Start-Sleep -Seconds 15
}
