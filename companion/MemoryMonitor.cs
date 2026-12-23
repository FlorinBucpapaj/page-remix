// Windows-only counter reader for the Page Remix native host.
//   MemoryMonitor <host's parent PID>   private bytes of the sidebar's renderer. No renderer
//                                       identifier comes from the extension.
//   MemoryMonitor tree <host PID>       what the host and everything it started use together
//                                       (live fact-check: speech model, local AI, CLI runs)
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Management;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;

static class MemoryMonitor {
    const int MiB = 1024 * 1024;

    static List<Process> Renderers(int parent) {
        // The development launcher adds cmd.exe between Node and the browser.
        string path = null;
        for (int i = 0; i < 3; i++) {
            using (var p = new ManagementObject("Win32_Process.Handle='" + parent + "'")) {
                var name = ((string)p["Name"]).ToLowerInvariant();
                if (name == "cmd.exe") {
                    parent = Convert.ToInt32(p["ParentProcessId"]);
                    continue;
                }
                if (name != "chrome.exe" && name != "msedge.exe" && name != "brave.exe" && name != "chromium.exe")
                    throw new InvalidOperationException();
                path = (string)p["ExecutablePath"];
                break;
            }
        }
        if (String.IsNullOrEmpty(path)) throw new InvalidOperationException();
        var result = new List<Process>();
        using (var search = new ManagementObjectSearcher(
            "SELECT ProcessId, CreationDate, ExecutablePath, CommandLine FROM Win32_Process WHERE ParentProcessId=" + parent))
        using (var children = search.Get()) {
            foreach (ManagementObject row in children) using (row) {
                string cmd = (string)row["CommandLine"] ?? "";
                if (!String.Equals(path, (string)row["ExecutablePath"], StringComparison.OrdinalIgnoreCase) ||
                    !Regex.IsMatch(cmd, @"(?:^|\s)--type=renderer(?:\s|$)") ||
                    !Regex.IsMatch(cmd, @"(?:^|\s)--extension-process(?:\s|$)")) continue;
                try {
                    var p = Process.GetProcessById(Convert.ToInt32(row["ProcessId"]));
                    // Retain a handle to the original process across samples, even if it exits.
                    var created = ManagementDateTimeConverter.ToDateTime((string)row["CreationDate"]);
                    if (p.Handle != IntPtr.Zero && Math.Abs((p.StartTime - created).TotalMilliseconds) <= 1)
                        result.Add(p);
                    else p.Dispose();
                } catch (ArgumentException) { /* renderer already exited */ }
                  catch (InvalidOperationException) { /* renderer exiting */ }
            }
        }
        return result;
    }

    static long Bytes(Process p) {
        p.Refresh();
        if (p.HasExited) throw new InvalidOperationException();
        return p.PrivateMemorySize64;
    }

    static Process Match(List<Process> candidates) {
        var possible = new Dictionary<Process, long>();
        foreach (var p in candidates) possible[p] = Bytes(p);
        int previous = 0;
        foreach (int size in new[] { 3 * MiB, 0, 5 * MiB, 0 }) {
            Console.WriteLine("probe " + size);
            if (Console.ReadLine() != "next") throw new InvalidOperationException();
            var matches = new Dictionary<Process, long>();
            foreach (var pair in possible) {
                long current = Bytes(pair.Key);
                if (Math.Abs((current - pair.Value) - (size - previous)) <= MiB / 2)
                    matches[pair.Key] = current;
            }
            possible = matches;
            previous = size;
        }
        if (possible.Count == 1) foreach (var p in possible.Keys) return p;
        return null;
    }

    // ---------------------------------------------------------------- tree

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct Entry {
        public int Size, Usage, Id; public IntPtr Heap; public int Module, Threads, Parent, Priority, Flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string File;
    }
    [DllImport("kernel32", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(int flags, int id);
    [DllImport("kernel32", CharSet = CharSet.Unicode)] static extern bool Process32FirstW(IntPtr snapshot, ref Entry e);
    [DllImport("kernel32", CharSet = CharSet.Unicode)] static extern bool Process32NextW(IntPtr snapshot, ref Entry e);
    [DllImport("kernel32")] static extern bool CloseHandle(IntPtr handle);

    class Member { public Process Process; public DateTime Started; public double Cpu; }
    // Handles stay open, so an ID can't be reused by another program while it is watched.
    static readonly Dictionary<int, Member> tree = new Dictionary<int, Member>();

    /** Finds the processes below the host. Returns the CPU milliseconds they used since the last call. */
    static double Update(int root, out long memory) {
        var children = new Dictionary<int, List<int>>();
        var snapshot = CreateToolhelp32Snapshot(2, 0);
        var e = new Entry { Size = Marshal.SizeOf(typeof(Entry)) };
        for (bool more = Process32FirstW(snapshot, ref e); more; more = Process32NextW(snapshot, ref e)) {
            List<int> list;
            if (!children.TryGetValue(e.Parent, out list)) children[e.Parent] = list = new List<int>();
            list.Add(e.Id);
        }
        CloseHandle(snapshot);

        double used = 0;
        memory = 0;
        int self = Process.GetCurrentProcess().Id;
        var seen = new HashSet<int>();
        var queue = new Queue<KeyValuePair<int, DateTime>>();
        queue.Enqueue(new KeyValuePair<int, DateTime>(root, DateTime.MinValue));
        while (queue.Count > 0) {
            var next = queue.Dequeue();
            int id = next.Key;
            if (id == self || !seen.Add(id)) continue;
            try {
                Member m;
                if (!tree.TryGetValue(id, out m)) {
                    var p = Process.GetProcessById(id);
                    // A program older than its "parent" belongs to an earlier process with that ID.
                    if (p.Handle == IntPtr.Zero || p.StartTime < next.Value) { p.Dispose(); continue; }
                    tree[id] = m = new Member { Process = p, Started = p.StartTime };
                }
                m.Process.Refresh();
                double cpu = m.Process.TotalProcessorTime.TotalMilliseconds;
                used += cpu - m.Cpu;
                m.Cpu = cpu;
                memory += m.Process.PrivateMemorySize64;
                List<int> list;
                if (children.TryGetValue(id, out list)) foreach (int c in list) queue.Enqueue(new KeyValuePair<int, DateTime>(c, m.Started));
            } catch (ArgumentException) { /* already gone */ }
              catch (InvalidOperationException) { /* just ended */ }
              catch (System.ComponentModel.Win32Exception) { /* not readable */ }
        }
        if (!tree.ContainsKey(root)) throw new InvalidOperationException();
        foreach (int id in new List<int>(tree.Keys)) if (!seen.Contains(id)) {
            // it ended since the last look: its last bit of work still counts
            try { used += Math.Max(0, tree[id].Process.TotalProcessorTime.TotalMilliseconds - tree[id].Cpu); }
            catch (InvalidOperationException) { }
            catch (System.ComponentModel.Win32Exception) { }
            tree[id].Process.Dispose();
            tree.Remove(id);
        }
        return used;
    }

    static int Owner(string instance) {
        int id;
        var parts = instance.Split('_');
        return parts.Length > 1 && parts[0] == "pid" && Int32.TryParse(parts[1], out id) ? id : -1;
    }

    static Dictionary<string, CounterSample> engines = new Dictionary<string, CounterSample>();
    /** Like Task Manager: the busiest kind of engine (3D, compute, ...). Null without GPU counters. */
    static double? Gpu(out long? memory) {
        memory = null;
        try {
            long bytes = 0;
            var dedicated = new PerformanceCounterCategory("GPU Process Memory").ReadCategory()["Dedicated Usage"];
            if (dedicated != null) foreach (InstanceData d in dedicated.Values) if (tree.ContainsKey(Owner(d.InstanceName))) bytes += d.RawValue;
            memory = bytes;
            var now = new Dictionary<string, CounterSample>();
            var kinds = new Dictionary<string, double>();
            var busy = new PerformanceCounterCategory("GPU Engine").ReadCategory()["Utilization Percentage"];
            if (busy != null) foreach (InstanceData d in busy.Values) {
                if (!tree.ContainsKey(Owner(d.InstanceName))) continue;
                now[d.InstanceName] = d.Sample;
                CounterSample before;
                if (!engines.TryGetValue(d.InstanceName, out before)) continue;
                string kind = d.InstanceName.Substring(d.InstanceName.IndexOf("engtype", StringComparison.Ordinal));
                double sum;
                kinds.TryGetValue(kind, out sum);
                kinds[kind] = sum + CounterSample.Calculate(before, d.Sample);
            }
            engines = now;
            double top = 0;
            foreach (double v in kinds.Values) top = Math.Max(top, v);
            return Math.Min(100, top);
        } catch (Exception) { return null; }
    }

    static int Tree(int root) {
        long memory;
        long? gpuMemory;
        Update(root, out memory);
        Gpu(out gpuMemory);
        var clock = Stopwatch.StartNew();
        System.Threading.Thread.Sleep(1000);
        do {
            double used = Update(root, out memory);
            double elapsed = Math.Max(1, clock.Elapsed.TotalMilliseconds);
            clock.Restart();
            double? gpu = Gpu(out gpuMemory);
            Console.WriteLine(String.Format(CultureInfo.InvariantCulture, "tree {0:0.0} {1} {2} {3}", used / elapsed * 100, memory,
                gpu.HasValue ? gpu.Value.ToString("0.0", CultureInfo.InvariantCulture) : "-",
                gpuMemory.HasValue ? gpuMemory.Value.ToString(CultureInfo.InvariantCulture) : "-"));
        } while (Console.ReadLine() == "next");
        return 0;
    }

    static int Main(string[] args) {
        try {
            if (args[0] == "tree") return Tree(Int32.Parse(args[1]));
            var candidates = Renderers(Int32.Parse(args[0]));
            if (candidates.Count == 0) return 1;
            // Retry once for unrelated activity. Never choose the closest match.
            var target = Match(candidates) ?? Match(candidates);
            foreach (var p in candidates) if (p != target) p.Dispose();
            if (target == null) return 1;
            do {
                Console.WriteLine(Bytes(target));
            } while (Console.ReadLine() == "next");
            return 0;
        } catch (Exception) {
            // A broken pipe, denied process access or an exited renderer ends monitoring.
            return 1;
        }
    }
}
