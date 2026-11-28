using System.Diagnostics;

namespace Spatia.Server.Tests;

public sealed class BrowserEditorBuild
{
    private static readonly Lazy<BrowserEditorBuild> Shared = new(() => new BrowserEditorBuild());
    private readonly DirectoryInfo _output = Directory.CreateTempSubdirectory("spatia-browser-editor-");

    private BrowserEditorBuild()
    {
        LargestModelJson = BuildAsync();
    }

    public static BrowserEditorBuild ForTestRun => Shared.Value;
    public string DirectoryPath => _output.FullName;
    public Task<string> LargestModelJson
    {
        get;
    }
    public Task Ready => LargestModelJson;

    private async Task<string> BuildAsync()
    {
        var start = new ProcessStartInfo("node")
        {
            WorkingDirectory = Path.GetFullPath("../../../../", AppContext.BaseDirectory),
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true,
        };
        start.ArgumentList.Add("tests/build-browser-editor.mjs");
        start.ArgumentList.Add(DirectoryPath);
        start.Environment.Remove("SPATIA_TEST_DATABASE_CONNECTION");
        start.Environment.Remove("ConnectionStrings__Spatia");
        using var process = Process.Start(start) ?? throw new InvalidOperationException("The editor build failed to start.");
        var output = process.StandardOutput.ReadToEndAsync();
        var error = process.StandardError.ReadToEndAsync();

        try
        {
            await process.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(90));
        }
        catch (TimeoutException)
        {
            if (!process.HasExited)
                process.Kill(entireProcessTree: true);

            await process.WaitForExitAsync();
            throw;
        }

        var model = await output;
        var diagnostics = await error;

        if (process.ExitCode != 0)
            throw new InvalidOperationException($"The browser editor build failed.\n{model}{diagnostics}");

        return model.Trim();
    }

    [After(HookType.Assembly)]
    public static async Task DeleteOutputAsync()
    {
        if (!Shared.IsValueCreated)
            return;

        var editor = Shared.Value;

        await editor.Ready.ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
        editor._output.Delete(recursive: true);
    }
}
