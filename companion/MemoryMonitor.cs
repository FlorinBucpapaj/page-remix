// Windows-only counter reader for the Page Remix native host. The only argument
// is the host's parent PID. No renderer identifier comes from the extension.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Management;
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

    static int Main(string[] args) {
        try {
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
