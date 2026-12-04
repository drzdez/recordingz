using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using Recordingz.Capture.Core;

namespace Recordingz.Capture.App;

/// <summary>
/// Up to 2.0.13 the MSI installed per user (%LOCALAPPDATA%\Programs\recordingz, a Startup shortcut of the user); from
/// 2.0.14 it installs per machine (Program Files, for all users). Windows Installer cannot upgrade across the two, so
/// the per-machine app removes the old per-user install of its user on start: it asks the old app to quit (as the old
/// installer did), then runs <c>msiexec /x</c> on the old product, which needs no admin rights. The recordings, the
/// configuration and the Python environment are not part of it and stay. Another user of the PC gets the same when
/// the app starts in their session (the Startup shortcut is now for all users).
/// </summary>
public static class PerUserInstall
{
    public const string UpgradeCode = "{6F1D2C3E-8A4B-4E57-9A0C-2B7D5E1F3A91}";  // installer/Package.wxs
    public static readonly TimeSpan QuitWait = TimeSpan.FromSeconds(90);
    public static readonly TimeSpan UninstallWait = TimeSpan.FromMinutes(5);

    /// <summary>The products to remove: those of the suite installed for this user only (AssignmentType 0; the
    /// per-machine install has 1).</summary>
    public static IReadOnlyList<string> PerUser(IEnumerable<(string Code, string? Assignment)> related) =>
        related.Where(p => p.Assignment == "0").Select(p => p.Code).ToList();

    /// <summary>Only the installed per-machine app cleans up: not a source build, not the old per-user app itself.</summary>
    public static bool RunsPerMachine(string baseDir, string programFiles) =>
        programFiles.Length > 0 &&
        Path.GetFullPath(baseDir).StartsWith(Path.TrimEndingDirectorySeparator(Path.GetFullPath(programFiles)) + Path.DirectorySeparatorChar,
                                             StringComparison.OrdinalIgnoreCase);

    /// <summary>The old install's folder: %LOCALAPPDATA%\Programs\recordingz.</summary>
    public static string OldDir(string localAppData) => Path.Combine(localAppData, "Programs", "recordingz");

    /// <summary>At start, before the single-instance check (an old app may hold it). False when an old app still runs
    /// (it refused to quit: a recording) – this start then leaves it be and the next one tries again.</summary>
    public static bool RemoveOld()
    {
        try
        {
            if (!RunsPerMachine(AppContext.BaseDirectory, Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles)))
                return true;
            var codes = PerUser(Related());
            if (codes.Count == 0)
                return true;
            var dir = OldDir(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData));
            if (!AskToQuit(dir))
            {
                Log.Warn($"the old per-user recordingz in {dir} did not quit (recording?): it is removed at a later start");
                return false;
            }
            foreach (var code in codes)
            {
                Log.Info($"removing the old per-user install {code} ({dir})");
                using var p = Process.Start(new ProcessStartInfo("msiexec.exe", $"/x {code} /qn LAUNCHAPP=0") { UseShellExecute = false });
                if (p is null || !p.WaitForExit(UninstallWait))
                    Log.Warn($"removing {code} did not finish in {UninstallWait.TotalMinutes:0} min");
                else if (p.ExitCode is 0 or 3010)
                    Log.Info($"old per-user install {code} removed");
                else
                    Log.Warn($"removing {code} failed: msiexec exit code {p.ExitCode}");
            }
        }
        catch (Exception e)
        {
            Log.Warn($"old per-user install not removed: {e.Message}");
        }
        return true;
    }

    /// <summary>The old app of this user quits on quit.request next to its exe; true once none runs.</summary>
    private static bool AskToQuit(string dir)
    {
        var exe = Path.Combine(dir, "recordingz-capture.exe");
        bool Running() => Process.GetProcessesByName("recordingz-capture").Any(p =>
        {
            try { return string.Equals(p.MainModule?.FileName, exe, StringComparison.OrdinalIgnoreCase); }
            catch (Exception) { return false; }  // another user's process
            finally { p.Dispose(); }
        });
        if (!Running())
            return true;
        var request = Path.Combine(dir, QuitRequest.FileName);
        File.WriteAllText(request, "");
        var until = DateTime.UtcNow + QuitWait;
        while (Running() && DateTime.UtcNow < until)
            Thread.Sleep(1000);
        try { File.Delete(request); }
        catch (Exception) { }
        return !Running();
    }

    private static IEnumerable<(string, string?)> Related()
    {
        var found = new List<(string, string?)>();
        var code = new StringBuilder(39);
        for (uint i = 0; MsiEnumRelatedProducts(UpgradeCode, 0, i, code) == 0; i++)
            found.Add((code.ToString(), Info(code.ToString(), "AssignmentType")));
        return found;
    }

    private static string? Info(string product, string property)
    {
        var len = 16u;
        var buf = new StringBuilder((int)len);
        return MsiGetProductInfo(product, property, buf, ref len) == 0 ? buf.ToString() : null;
    }

    [DllImport("msi.dll", CharSet = CharSet.Unicode)]
    private static extern uint MsiEnumRelatedProducts(string upgradeCode, uint reserved, uint index, StringBuilder productCode);

    [DllImport("msi.dll", CharSet = CharSet.Unicode)]
    private static extern uint MsiGetProductInfo(string product, string property, StringBuilder value, ref uint len);
}
