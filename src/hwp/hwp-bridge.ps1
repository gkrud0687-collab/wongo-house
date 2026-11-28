# HWP live bridge: finds the running Hancom HWP in the Running Object Table
# and returns the current document text as one JSON line per "read" command.
# Keep this file ASCII-only (Windows PowerShell 5.1 reads BOM-less files as ANSI).
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
public static class HwpRot {
    [DllImport("ole32.dll")] static extern int GetRunningObjectTable(int reserved, out IRunningObjectTable prot);
    [DllImport("ole32.dll")] static extern int CreateBindCtx(int reserved, out IBindCtx ctx);
    public static object Find() {
        IRunningObjectTable rot; IEnumMoniker en; IBindCtx ctx;
        if (GetRunningObjectTable(0, out rot) != 0) return null;
        if (CreateBindCtx(0, out ctx) != 0) return null;
        rot.EnumRunning(out en);
        IMoniker[] m = new IMoniker[1];
        while (en.Next(1, m, IntPtr.Zero) == 0) {
            string name = null;
            try { m[0].GetDisplayName(ctx, null, out name); } catch { continue; }
            if (name != null && name.ToLowerInvariant().Contains("hwpobject")) {
                object o; rot.GetObject(m[0], out o); return o;
            }
        }
        return null;
    }
    // every HwpObject in the ROT (one per running HWP window/process)
    public static System.Collections.Generic.List<object> FindAll() {
        var list = new System.Collections.Generic.List<object>();
        IRunningObjectTable rot; IEnumMoniker en; IBindCtx ctx;
        if (GetRunningObjectTable(0, out rot) != 0) return list;
        if (CreateBindCtx(0, out ctx) != 0) return list;
        rot.EnumRunning(out en);
        IMoniker[] m = new IMoniker[1];
        while (en.Next(1, m, IntPtr.Zero) == 0) {
            string name = null;
            try { m[0].GetDisplayName(ctx, null, out name); } catch { continue; }
            if (name != null && name.ToLowerInvariant().Contains("hwpobject")) {
                try { object o; rot.GetObject(m[0], out o); if (o != null) list.Add(o); } catch { }
            }
        }
        return list;
    }
}
"@

$invoke = [System.Reflection.BindingFlags]::InvokeMethod
$getProp = [System.Reflection.BindingFlags]::GetProperty

function Out-Json($obj) { [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress -Depth 6)); [Console]::Out.Flush() }

# Two ways to read the body text with InitScan/GetText/ReleaseScan.
# (GetTextFile is NOT used: it pops up the "text document type" save dialog.)
# If both fail, the app falls back to reading the saved file from disk.

function Add-Piece($sb, $state, $s) {
    if ($state -eq 2 -or $state -eq 3) { [void]$sb.Append([string]$s) }
    if ($state -eq 3) { [void]$sb.Append("`n") }
}

# 1) reflection with a by-ref parameter
function Read-TextReflect($obj) {
    $t = $obj.GetType()
    [void]$t.InvokeMember('InitScan', $invoke, $null, $obj, [object[]]@(0, 0x77))
    $sb = New-Object System.Text.StringBuilder
    $pm = New-Object System.Reflection.ParameterModifier 1
    $pm[0] = $true
    $mods = [System.Reflection.ParameterModifier[]]@($pm)
    $state = 0
    $saw = $false
    try {
        for ($i = 0; $i -lt 2000000; $i++) {
            $a = [object[]]@('')
            $state = [int]$t.InvokeMember('GetText', $invoke, $null, $obj, $a, $mods, $null, $null)
            if ($state -le 1 -or $state -ge 101) { break }
            if ($state -eq 2) { $saw = $true }
            Add-Piece $sb $state $a[0]
        }
    } finally {
        try { [void]$t.InvokeMember('ReleaseScan', $invoke, $null, $obj, $null) } catch { }
    }
    if ($state -ge 101 -and $sb.Length -eq 0) { throw "GetText state $state" }
    if ($saw -and $sb.ToString().Trim().Length -eq 0) { throw 'GetText returned no characters (by-ref value not passed back)' }
    return $sb.ToString()
}

# 2) PowerShell's own COM adapter with [ref]
function Read-TextAdapter($obj) {
    [void]$obj.InitScan(0, 0x77)
    $sb = New-Object System.Text.StringBuilder
    $state = 0
    $saw = $false
    try {
        for ($i = 0; $i -lt 2000000; $i++) {
            $s = ''
            $state = [int]$obj.GetText([ref]$s)
            if ($state -le 1 -or $state -ge 101) { break }
            if ($state -eq 2) { $saw = $true }
            Add-Piece $sb $state $s
        }
    } finally {
        try { [void]$obj.ReleaseScan() } catch { }
    }
    if ($state -ge 101 -and $sb.Length -eq 0) { throw "GetText state $state" }
    if ($saw -and $sb.ToString().Trim().Length -eq 0) { throw 'GetText returned no characters (by-ref value not passed back)' }
    return $sb.ToString()
}

# 3) page by page with GetPageText (returns a plain string, no by-ref needed)
function Read-TextPages($obj) {
    $t = $obj.GetType()
    $n = [int]$t.InvokeMember('PageCount', $getProp, $null, $obj, $null)
    $sb = New-Object System.Text.StringBuilder
    for ($p = 0; $p -lt $n; $p++) {
        [void]$sb.Append([string]$t.InvokeMember('GetPageText', $invoke, $null, $obj, [object[]]@($p, 0)))
        [void]$sb.Append("`n")
    }
    return $sb.ToString()
}

function Get-HwpPath($obj) {
    try { return [string]$obj.GetType().InvokeMember('Path', $getProp, $null, $obj, $null) } catch { }
    try { return [string]$obj.Path } catch { }
    return $null
}

function Run-Method($m, $obj) {
    switch ($m) {
        'pagetext' { return Read-TextPages $obj }
        'reflect'  { return Read-TextReflect $obj }
        'adapter'  { return Read-TextAdapter $obj }
    }
    throw "unknown method $m"
}

# Pick the HWP document to read. Searched again on every command, so closing file A
# and opening file B (even in a new HWP window) is picked up.
$lastPath = $null
function Select-Hwp {
    $alive = New-Object System.Collections.ArrayList
    foreach ($o in [HwpRot]::FindAll()) {
        $p = Get-HwpPath $o
        if ($null -ne $p) { [void]$alive.Add(@{ obj = $o; path = $p }) }   # $null path = dead window
    }
    $script:allPaths = @($alive | ForEach-Object { $_.path })
    if ($alive.Count -eq 0) { return $null }
    if ($script:lastPath) { foreach ($c in $alive) { if ($c.path -eq $script:lastPath) { return $c } } }
    foreach ($c in $alive) { if ($c.path -ne '') { return $c } }
    return $alive[0]
}

# Commands (one per line):
#   version       -> installed HWP version (for the connection check button)
#   diag          -> path + text (or error) from every method, so the app can pick the right one
#   read <method> -> path + text from one method ("read none" = path only)
while ($true) {
    $line = [Console]::In.ReadLine()
    if ($line -eq $null -or $line -eq 'quit') { break }
    $parts = $line.Trim().Split(' ')
    if ($parts[0] -eq 'version') {
        # Wongo House: report the installed HWP program version for the connection check
        $info = @{ ok = $true; kind = 'version'; product = $null; file = $null; exe = $null; com = $null; found = $false }
        try {
            $proc = Get-Process -Name 'Hwp' -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($proc) {
                $info.exe = $proc.Path
                $vi = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($proc.Path)
                $info.product = $vi.ProductVersion; $info.file = $vi.FileVersion; $info.name = $vi.ProductName
            }
        } catch { $info.procError = $_.Exception.Message }
        try {
            $o = [HwpRot]::Find()
            if ($o) { $info.found = $true; try { $info.com = [string]$o.GetType().InvokeMember('Version', $getProp, $null, $o, $null) } catch { } }
        } catch { }
        Out-Json $info
        continue
    }
    try {
        $sel = Select-Hwp
        if ($null -eq $sel) { Out-Json @{ ok = $false; reason = 'notfound' }; continue }
        $hwp = $sel.obj
        $path = $sel.path
        $script:lastPath = $path
        if ($parts[0] -eq 'diag') {
            $results = @{}
            foreach ($m in @('pagetext', 'reflect', 'adapter')) {
                try { $results[$m] = @{ text = (Run-Method $m $hwp) } }
                catch { $results[$m] = @{ error = $_.Exception.Message } }
            }
            Out-Json @{ ok = $true; kind = 'diag'; path = $path; results = $results; open = $script:allPaths }
            continue
        }
        $m = 'none'
        if ($parts.Length -gt 1) { $m = $parts[1] }
        if ($m -eq 'none') { Out-Json @{ ok = $true; kind = 'read'; path = $path; text = $null; open = $script:allPaths }; continue }
        $text = $null; $err = $null
        try { $text = Run-Method $m $hwp } catch { $err = $_.Exception.Message }
        # tab switched while reading -> the text may belong to another document; skip this round
        $path2 = Get-HwpPath $hwp
        if ($null -ne $path2 -and $path2 -ne $path) { Out-Json @{ ok = $true; kind = 'read'; path = $path2; text = $null; method = $m; switching = $true; open = $script:allPaths }; $script:lastPath = $path2; continue }
        Out-Json @{ ok = $true; kind = 'read'; path = $path; text = $text; method = $m; scanError = $err; open = $script:allPaths }
    } catch {
        Out-Json @{ ok = $false; reason = 'error'; message = $_.Exception.Message }
    }
}
