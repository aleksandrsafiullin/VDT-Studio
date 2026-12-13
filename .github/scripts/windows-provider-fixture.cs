// Built only in the disposable installer-smoke profile. Provide genuine .exe
// entrypoints, without shell wrappers or any changes to the packaged app.
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Threading.Tasks;

class ProviderFixture
{
    static Task Pump(Stream input, Stream output)
    {
        return Task.Factory.StartNew(() => {
            var bytes = new byte[8192];
            int count;
            using (output) {
                while ((count = input.Read(bytes, 0, bytes.Length)) != 0) {
                    output.Write(bytes, 0, count);
                    // A handshake is often smaller than a pipe buffer. Neither
                    // endpoint closes stdin between requests in a warm session.
                    output.Flush();
                }
            }
        }, TaskCreationOptions.LongRunning);
    }

    static int Main(string[] args)
    {
        var file = Assembly.GetExecutingAssembly().Location;
        var provider = Path.GetFileNameWithoutExtension(file);
        var bin = Path.GetDirectoryName(file);
        if (provider != "codex" && provider != "claude") return 2;
        if (args.Length == 1 && args[0] == "--version") {
            Console.WriteLine(provider == "codex" ? "codex-cli 0.177.1" : "2.1.323 (Claude Code)");
            return 0;
        }
        // No stdin, prompt, path or credential from a caller is ever appended
        // to the command. Bridge raw pipes even without an attached console.
        var mode = Array.Exists(args, a => a == "--input-format") ? "stream" :
            Array.Exists(args, a => a == "exec") ? "exec" :
            Array.Exists(args, a => a == "app-server") ? "app-server" :
            Array.Exists(args, a => a == "login" || a == "auth") ? "status" :
            Array.Exists(args, a => a == "debug") ? "models" : null;
        if (mode == null) return 3;
        var runtime = Path.GetFullPath(Path.Combine(bin, "..", "application", "runtime", "node.exe"));
        var fixture = Path.GetFullPath(Path.Combine(bin, "..", "..", "windows-provider-fixture.mjs"));
        using (var process = Process.Start(new ProcessStartInfo {
            FileName = runtime,
            Arguments = "\"" + fixture + "\" " + provider + " " + mode,
            UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true
        })) {
            Pump(Console.OpenStandardInput(), process.StandardInput.BaseStream);
            var output = Pump(process.StandardOutput.BaseStream, Console.OpenStandardOutput());
            var errors = Pump(process.StandardError.BaseStream, Console.OpenStandardError());
            process.WaitForExit();
            Task.WaitAll(output, errors);
            return process.ExitCode;
        }
    }
}
