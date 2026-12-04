using Recordingz.Capture.Core;

namespace Recordingz.Capture.App;

/// <summary>The installer asks a running app to quit before an upgrade or uninstall replaces its files: it drops
/// <c>quit.request</c> and waits for the process to end. A file rather than a named event: the installer's custom
/// action may run in another session, where <c>Local\</c> names differ. The per-machine MSI (2.0.14 on) drops it into
/// %ProgramData%\recordingz (<see cref="SharedDir"/>), where the app of every signed-in user sees it; the per-user MSI
/// before dropped it next to the exe, which is still watched (a source build, an older installer).</summary>
public static class QuitRequest
{
    public const string FileName = "quit.request";

    /// <summary>%ProgramData%\recordingz: created by the MSI, writable by all users.</summary>
    public static string SharedDir =>
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "recordingz");

    /// <summary>Watches <paramref name="dir"/> for the request file; deletes a stale one first, so that an app
    /// started after an aborted install does not quit at once. With <paramref name="shared"/> the request is left for
    /// the apps of the other users (the installer removes it). Null when the folder cannot be watched (or does not
    /// exist: no per-machine install).</summary>
    public static FileSystemWatcher? Watch(string dir, Action onRequest, bool shared = false)
    {
        if (!Directory.Exists(dir))
            return null;
        var path = Path.Combine(dir, FileName);
        TryDelete(path);
        try
        {
            var w = new FileSystemWatcher(dir, FileName) { NotifyFilter = NotifyFilters.FileName | NotifyFilters.LastWrite };
            FileSystemEventHandler handler = (_, _) =>
            {
                if (!shared)
                    TryDelete(path);
                onRequest();
            };
            w.Created += handler;
            w.Changed += handler;
            w.EnableRaisingEvents = true;
            return w;
        }
        catch (Exception e)
        {
            Log.Warn($"cannot watch {dir} for the installer's quit request: {e.Message}");
            return null;
        }
    }

    private static void TryDelete(string path)
    {
        try { File.Delete(path); }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }
}
