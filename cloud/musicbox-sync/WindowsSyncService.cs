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
        private IntPtr job; private Timer gamingTimer; private int gamingBusy;
        private readonly object gate = new object();

        static void Main(string[] args) {
            if (args.Length != 0 && args[0] == "--probe-gaming") {
                int value=ProbeGaming(args); if(value<2) Console.WriteLine(value==1?"playing":"idle"); Environment.ExitCode=value<2?0:2;
                return;
            }
            if (args.Length != 0) { Environment.ExitCode = 2; return; }
            using (var service = new SyncService()) Run(service);
        }
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct ProbeEntry {
            public uint Size, Usage, ProcessId;
            public UIntPtr HeapId;
            public uint ModuleId, Threads, ParentId;
            public int Priority;
            public uint Flags;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string Name;
        }
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
        [DllImport("kernel32.dll", EntryPoint="Process32FirstW", CharSet=CharSet.Unicode, SetLastError=true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool ProbeFirst(IntPtr h, ref ProbeEntry row);
        [DllImport("kernel32.dll", EntryPoint="Process32NextW", CharSet=CharSet.Unicode, SetLastError=true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool ProbeNext(IntPtr h, ref ProbeEntry row);
        private static int ProbeGaming(string[] args) {
            if(args.Length<2 || args.Length>33)return 2;
            var names=new System.Collections.Generic.HashSet<string>(StringComparer.OrdinalIgnoreCase);
            for(int i=1;i<args.Length;i++){
                string name=args[i];
                if(!System.Text.RegularExpressions.Regex.IsMatch(name, @"\A[A-Za-z0-9._-]{1,96}\.exe\z",
                        System.Text.RegularExpressions.RegexOptions.IgnoreCase))return 2;
                names.Add(name);
            }
            var h=CreateToolhelp32Snapshot(2,0);
            if(h==new IntPtr(-1))return 2;
            try {
                var row=new ProbeEntry();
                row.Size=(uint)Marshal.SizeOf(typeof(ProbeEntry));
                if(!ProbeFirst(h,ref row))return 2;
                do {
                    if(names.Contains(row.Name))return 1;
                }while(ProbeNext(h,ref row));
                if(Marshal.GetLastWin32Error()!=18)return 2;
                return 0;
            }finally{CloseHandle(h);}
        }
        private static readonly string[] GameNames={
            "--probe-gaming","VALORANT-Win64-Shipping.exe","FortniteClient-Win64-Shipping.exe",
            "RocketLeague.exe","cs2.exe","r5apex.exe","RainbowSix.exe","RainbowSix_BE.exe","GTA5.exe","GTA5_Enhanced.exe"
        };
        private void UpdateGaming(object state) {
            if(Interlocked.Exchange(ref gamingBusy,1)!=0)return;
            try {
                string file=(string)state, temp=file+".tmp";
                int v=ProbeGaming(GameNames);
                long utc=(DateTime.UtcNow.Ticks-new DateTime(1970,1,1,0,0,0,DateTimeKind.Utc).Ticks)/10000;
                File.WriteAllText(temp,utc.ToString(System.Globalization.CultureInfo.InvariantCulture)+":"+v);
                if(File.Exists(file)) {try{File.Replace(temp,file,null);}catch{File.WriteAllText(file,File.ReadAllText(temp));File.Delete(temp);}}
                else File.Move(temp,file);
            } catch {} finally {Interlocked.Exchange(ref gamingBusy,0);}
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
                var marker=Path.Combine(Path.GetDirectoryName(cfg),"jobs","gaming-status");
                UpdateGaming(marker);
                gamingTimer=new Timer(UpdateGaming,marker,2000,2000);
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
        protected override void OnStop() { lock (gate) { if(gamingTimer!=null){gamingTimer.Dispose();gamingTimer=null;} StopJob(); } }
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
