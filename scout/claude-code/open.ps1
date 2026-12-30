# Brings the VS Code window for a folder to the front (Windows).
# The folder name comes from SCOUT_FOLDER. Exits 0 if that window is now in front.
# With SCOUT_WAIT set, it changes nothing: it waits until you look at that window yourself.
$folder = $env:SCOUT_FOLDER
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public class ScoutWindow { public IntPtr Handle; public string Title; public int Pid; }
public static class ScoutWindows {
  delegate bool Each(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each cb, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int max);
  public static List<ScoutWindow> All() {
    var list = new List<ScoutWindow>();
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      if (!IsWindowVisible(h)) return true;
      var s = new StringBuilder(1024); GetWindowText(h, s, 1024);
      if (s.Length == 0) return true;
      uint pid; GetWindowThreadProcessId(h, out pid);
      list.Add(new ScoutWindow { Handle = h, Title = s.ToString(), Pid = (int)pid });
      return true;
    }, IntPtr.Zero);
    return list;
  }
  public static ScoutWindow Current() {
    IntPtr h = GetForegroundWindow();
    foreach (var w in All()) if (w.Handle == h) return w;
    return null;
  }
  static bool Front(IntPtr h) { System.Threading.Thread.Sleep(120); return GetForegroundWindow() == h; }
  public static bool Show(IntPtr h) {
    if (IsIconic(h)) ShowWindow(h, 9);
    SetForegroundWindow(h);
    if (Front(h)) return true;
    // Windows only lets a program do this right after a key press, so tap Alt.
    keybd_event(0x12, 0, 0, UIntPtr.Zero); keybd_event(0x12, 0, 2, UIntPtr.Zero);
    SetForegroundWindow(h);
    return Front(h);
  }
}
'@

# Titles look like "file.js - folder - Visual Studio Code".
function Select-Window($windows, $folder) {
  $exact = @($windows | Where-Object { @($_.Title -split ' - ' | ForEach-Object { ($_ -replace '\s*[\[(].*$', '').Trim() }) -contains $folder })
  if ($exact.Count) { return $exact[0] }
  if (@($windows).Count -eq 1) { return @($windows)[0] }
}

if ($env:SCOUT_TEST) { return }
function Get-EditorWindows {
  $ids = @(Get-Process -Name 'Code', 'Code - Insiders', 'VSCodium', 'Cursor', 'Windsurf' -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
  @([ScoutWindows]::All() | Where-Object { $ids -contains $_.Pid })
}
if ($env:SCOUT_WAIT) {
  $last = [IntPtr]::Zero
  $end = (Get-Date).AddHours(3)
  while ((Get-Date) -lt $end) {
    $now = [ScoutWindows]::Current()
    # Only look closer when you switch windows, or when the title could have changed.
    if ($now -and ($now.Handle -ne $last -or $now.Title -like '*Visual Studio Code*' -or $now.Title -like '*Cursor*')) {
      $last = $now.Handle
      $target = Select-Window @(Get-EditorWindows) $folder
      if ($target -and $target.Handle -eq $now.Handle) { exit 0 }
    }
    Start-Sleep -Milliseconds 600
  }
  exit 1
}
$window = Select-Window @(Get-EditorWindows) $folder
if ($window -and [ScoutWindows]::Show($window.Handle)) { exit 0 }
exit 1
