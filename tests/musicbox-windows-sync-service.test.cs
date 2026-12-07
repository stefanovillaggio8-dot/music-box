using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using MusicBox.Windows;

internal static class WindowsSyncServiceTest {
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")] private static extern uint WaitForSingleObject(IntPtr handle, uint timeout);
    private static string Quote(string value) { return "\"" + value + "\""; }

    private static void Main(string[] args) {
        if (args.Length == 1) {
            var ping = Path.Combine(Environment.SystemDirectory, "ping.exe");
            using (var child = Process.Start(new ProcessStartInfo(ping, "-n 120 127.0.0.1") {
                UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardOutput = true, RedirectStandardError = true
            })) {
                File.WriteAllText(args[0], child.Id.ToString());
                Thread.Sleep(120000);
            }
            return;
        }

        string self = System.Reflection.Assembly.GetExecutingAssembly().Location;
        string marker = Path.Combine(Path.GetDirectoryName(self), "test-child.pid");
        IntPtr parent;
        uint pid;
        var job = SyncService.LaunchContained(self, Quote(self) + " " + Quote(marker),
                                              Path.GetDirectoryName(self), out parent, out pid);
        Process descendant = null;
        try {
            try {
                for (int i = 0; i < 50 && !File.Exists(marker); i++) Thread.Sleep(100);
                if (pid == 0 || !File.Exists(marker) || WaitForSingleObject(parent, 0) != 258)
                    throw new Exception("Test parent must be live and start a descendant.");
                descendant = Process.GetProcessById(Int32.Parse(File.ReadAllText(marker)));
                if (WaitForSingleObject(descendant.Handle, 0) != 258)
                    throw new Exception("Test descendant is not active.");
            } finally { CloseHandle(job); }
            if (WaitForSingleObject(parent, 5000) != 0 ||
                WaitForSingleObject(descendant.Handle, 5000) != 0)
                throw new Exception("Closing the job must stop both parent and descendant.");
        } finally {
            if (descendant != null) descendant.Dispose();
            CloseHandle(parent);
            if (File.Exists(marker)) File.Delete(marker);
        }
        Console.WriteLine("PASS: actual Windows job object stopped the child and its descendant");
    }
}
