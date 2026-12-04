using Recordingz.Capture.App;

namespace Recordingz.Capture.Tests;

public class PerUserInstallTests
{
    [Fact]
    public void Only_the_suites_per_user_products_are_removed()
    {
        var related = new (string, string?)[]
        {
            ("{A2987088-7363-4574-9086-36BC625077C1}", "0"),  // 2.0.12, per user
            ("{11111111-2222-3333-4444-555555555555}", "1"),  // the per-machine install itself
            ("{66666666-7777-8888-9999-000000000000}", null), // no answer
        };
        Assert.Equal(["{A2987088-7363-4574-9086-36BC625077C1}"], PerUserInstall.PerUser(related));
        Assert.Empty(PerUserInstall.PerUser([]));
    }

    [Theory]
    [InlineData(@"C:\Program Files\recordingz\", @"C:\Program Files", true)]
    [InlineData(@"c:\program files\recordingz\", @"C:\Program Files\", true)]
    [InlineData(@"C:\Users\x\AppData\Local\Programs\recordingz\", @"C:\Program Files", false)]  // the old per-user app
    [InlineData(@"D:\projects\recordingz\capture\bin\Debug\", @"C:\Program Files", false)]       // a source build
    [InlineData(@"C:\Program Files (x86)\other\", @"C:\Program Files", false)]
    [InlineData(@"C:\Program Files\recordingz\", "", false)]
    public void Only_the_per_machine_app_cleans_up(string baseDir, string programFiles, bool cleans) =>
        Assert.Equal(cleans, PerUserInstall.RunsPerMachine(baseDir, programFiles));

    [Fact]
    public void The_old_install_folder_is_under_local_app_data() =>
        Assert.Equal(@"C:\Users\x\AppData\Local\Programs\recordingz", PerUserInstall.OldDir(@"C:\Users\x\AppData\Local"));

    [Fact]
    public void The_upgrade_code_is_the_installers()
    {
        var wxs = File.ReadAllText(Path.Combine(Repo(), "installer", "Package.wxs"));
        Assert.Contains($"UpgradeCode=\"{PerUserInstall.UpgradeCode.Trim('{', '}').ToLowerInvariant()}\"", wxs);
        Assert.Contains("Scope=\"perMachine\"", wxs);
    }

    [Fact]
    public void A_shared_quit_request_is_left_for_the_other_users_apps()
    {
        var dir = Path.Combine(Path.GetTempPath(), "recordingz-quit-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        try
        {
            File.WriteAllText(Path.Combine(dir, QuitRequest.FileName), "");  // stale: deleted when watching starts
            var asked = new ManualResetEventSlim();
            using var w = QuitRequest.Watch(dir, asked.Set, shared: true);
            Assert.NotNull(w);
            Assert.False(File.Exists(Path.Combine(dir, QuitRequest.FileName)));
            File.WriteAllText(Path.Combine(dir, QuitRequest.FileName), "");
            Assert.True(asked.Wait(TimeSpan.FromSeconds(5)));
            Thread.Sleep(200);
            Assert.True(File.Exists(Path.Combine(dir, QuitRequest.FileName)), "the installer removes it, not the first app");
            Assert.Null(QuitRequest.Watch(Path.Combine(dir, "missing"), () => { }, shared: true));
        }
        finally
        {
            Directory.Delete(dir, true);
        }
    }

    private static string Repo()
    {
        var d = new DirectoryInfo(AppContext.BaseDirectory);
        while (d is not null && !File.Exists(Path.Combine(d.FullName, "CHANGELOG.md")))
            d = d.Parent;
        return d?.FullName ?? throw new DirectoryNotFoundException("repository root");
    }
}
