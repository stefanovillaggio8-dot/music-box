using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.ServiceProcess;
using System.Security.Principal;
using System.Threading;

namespace MusicBox.Windows {
    // Requires an installer to provision signed/trusted files and ACLs before registering.
    // The host never reads argv, PATH, credentials or per-user writable executables.
    internal sealed class SyncService : ServiceBase {
        private const uint Suspended = 4, NoWindow = 0x08000000, KillOnClose = 0x2000;
        private IntPtr job;
        private readonly object gate = new object();

        static void Main() {
            using (var service = new SyncService()) Run(service);
        }
        internal SyncService() {
            ServiceName = "MusicBoxSync";
            CanShutdown = true;
            AutoLog = false;
        }
        protected override void OnStart(string[] args) {
            lock (gate) {
                using (var identity = WindowsIdentity.GetCurrent())
                    if (!identity.User.IsWellKnown(WellKnownSidType.LocalServiceSid) || !IsTokenRestricted(identity.Token))
                        throw new InvalidOperationException("Run the service as LocalService with a restricted service SID.");
                var app = AppDomain.CurrentDomain.BaseDirectory;
                var node = Path.Combine(app, "node.exe");
                var runner = Path.Combine(app, "runner.mjs");
                var cfg = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
                                       "MusicBoxSync", "config.json");
                if (!File.Exists(node) || !File.Exists(runner) || !File.Exists(cfg))
                    throw new InvalidOperationException("Music Box service files are not provisioned.");
                IntPtr child;
                uint pid;
                job = LaunchContained(node, Quote(node) + " " + Quote(runner) + " " + Quote(cfg) + " --windows-service", app,
                                      out child, out pid);
                var childJob = job;
                if (!ThreadPool.QueueUserWorkItem(delegate { MonitorChild(child, childJob); })) {
                    StopJob();
                    CloseHandle(child);
                    throw new InvalidOperationException("Could not monitor the Music Box runner.");
                }
            }
        }
        // Kept independent of SCM for an unprivileged integration test using a
        // harmless local process. No caller-supplied paths enter from SCM.
        internal static IntPtr LaunchContained(string executable, string command, string cwd,
                                                out IntPtr child, out uint pid) {
            var limits = new Extended();
            limits.Basic.Flags = KillOnClose;
            var startup = new Startup();
            startup.Size = Marshal.SizeOf(typeof(Startup));
            ProcessInfo proc = new ProcessInfo();
            var handle = CreateJobObject(IntPtr.Zero, null);
            if (handle == IntPtr.Zero) throw new Win32Exception();
            try {
                if (!SetInformationJobObject(handle, 9, ref limits, (uint)Marshal.SizeOf(typeof(Extended))))
                    throw new Win32Exception();
                var cmd = new System.Text.StringBuilder(command);
                if (!CreateProcess(executable, cmd, IntPtr.Zero, IntPtr.Zero, false,
                                   Suspended | NoWindow, IntPtr.Zero, cwd, ref startup, out proc))
                    throw new Win32Exception();
                if (!AssignProcessToJobObject(handle, proc.Process) || ResumeThread(proc.Thread) == UInt32.MaxValue)
                    throw new Win32Exception();
                child = proc.Process;
                pid = proc.ProcessId;
                proc.Process = IntPtr.Zero;
                return handle;
            } catch {
                if (proc.Process != IntPtr.Zero) TerminateProcess(proc.Process, 1);
                CloseHandle(handle);
                throw;
            } finally {
                if (proc.Thread != IntPtr.Zero) CloseHandle(proc.Thread);
                if (proc.Process != IntPtr.Zero) CloseHandle(proc.Process);
            }
        }
        private void MonitorChild(IntPtr child, IntPtr childJob) {
            WaitForSingleObject(child, UInt32.MaxValue);
            CloseHandle(child);
            lock (gate) {
                if (job != childJob) return; // Normal SCM stop; never restart on user shutdown.
                // Abnormal stop; SCM recovery can restart this service after a delay.
                StopJob();
                Environment.Exit(1);
            }
        }
        [DllImport("advapi32.dll")] private static extern bool IsTokenRestricted(IntPtr token);
        [DllImport("kernel32.dll")] private static extern uint WaitForSingleObject(IntPtr handle, uint timeout);
        private static string Quote(string value) {
            // Fixed filenames, never a caller-controlled argument.
            if (value.IndexOf('"') >= 0) throw new ArgumentException("Invalid service path.");
            return "\"" + value + "\"";
        }
        protected override void OnStop() { lock (gate) StopJob(); }
        protected override void OnShutdown() { OnStop(); base.OnShutdown(); }
        private void StopJob() {
            if (job == IntPtr.Zero) return;
            CloseHandle(job);
            job = IntPtr.Zero;
        }
        [StructLayout(LayoutKind.Sequential)] private struct Basic {
            public long PerProcess, PerJob;
            public uint Flags;
            public UIntPtr MinWorking, MaxWorking;
            public uint ActiveLimit;
            public UIntPtr Affinity;
            public uint Priority, Schedule;
        }
        [StructLayout(LayoutKind.Sequential)] private struct Extended {
            public Basic Basic;
            public ulong ReadOperations, WriteOperations, OtherOperations, ReadBytes, WriteBytes, OtherBytes;
            public UIntPtr ProcessLimit, JobLimit, PeakProcess, PeakJob;
        }
        [StructLayout(LayoutKind.Sequential)] private struct Startup {
            public int Size;
            public IntPtr Reserved, Desktop, Title;
            public uint X, Y, XSize, YSize, XChars, YChars, Fill, Flags;
            public ushort Show, ReservedSize;
            public IntPtr ReservedPtr, Input, Output, Error;
        }
        [StructLayout(LayoutKind.Sequential)] private struct ProcessInfo {
            public IntPtr Process, Thread;
            public uint ProcessId, ThreadId;
        }
        [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
        private static extern IntPtr CreateJobObject(IntPtr security, string name);
        [DllImport("kernel32.dll", SetLastError=true)]
        private static extern bool SetInformationJobObject(IntPtr job, int type, ref Extended data, uint length);
        [DllImport("kernel32.dll", SetLastError=true)]
        private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
        [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
        private static extern bool CreateProcess(string app, System.Text.StringBuilder command, IntPtr processAttrs,
            IntPtr threadAttrs, bool inherit, uint flags, IntPtr env, string cwd,
            ref Startup startup, out ProcessInfo process);
        [DllImport("kernel32.dll", SetLastError=true)] private static extern uint ResumeThread(IntPtr thread);
        [DllImport("kernel32.dll", SetLastError=true)] private static extern bool TerminateProcess(IntPtr process, uint code);
        [DllImport("kernel32.dll", SetLastError=true)] private static extern bool CloseHandle(IntPtr handle);
    }
}
