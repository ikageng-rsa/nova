# Keeps the join service running, restarting it when it exits; logs to debug/serve.log.
$ErrorActionPreference = 'Continue'
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo
New-Item -ItemType Directory -Force (Join-Path $repo 'debug') | Out-Null
$log = Join-Path $repo 'debug\serve.log'

# A job object ends the service and its browser when this script ends.
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
public static class NovaJob {
  // Stopping the task ends the parent console, not this script
  public static void ExitWithParent(int parentId) {
    Process parent;
    try { parent = Process.GetProcessById(parentId); } catch { return; }
    var t = new Thread(() => { parent.WaitForExit(); Environment.Exit(0); });
    t.IsBackground = true;
    t.Start();
  }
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
$parentId = (Get-CimInstance Win32_Process -Filter "ProcessId = $PID").ParentProcessId
[NovaJob]::ExitWithParent([int]$parentId)

# One wrapper at a time
$older = @(Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" |
  Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*serve-forever.ps1*' })
foreach ($p in $older) { taskkill /F /PID $p.ProcessId 2>$null | Out-Null }
if ($older.Count) { Start-Sleep -Seconds 3 }

# End a service left by an earlier wrapper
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
  # cmd keeps the log UTF-8
  cmd /c "npx tsx src/index.ts --serve >> `"$log`" 2>&1"
  Add-Content -Path $log -Value "$(Get-Date -Format o) join service exited with code $LASTEXITCODE; restarting in 15s"
  Start-Sleep -Seconds 15
}
