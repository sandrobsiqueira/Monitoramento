using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Net;
using System.Security.Principal;
using System.Text;
using System.Threading;
using LibreHardwareMonitor.Hardware;

namespace NetPulseHardwareProbe
{
    sealed class UpdateVisitor : IVisitor
    {
        public void VisitComputer(IComputer computer)
        {
            computer.Traverse(this);
        }

        public void VisitHardware(IHardware hardware)
        {
            try
            {
                hardware.Update();
                foreach (IHardware sub in hardware.SubHardware)
                {
                    sub.Accept(this);
                }
            }
            catch { }
        }

        public void VisitSensor(ISensor sensor) { }
        public void VisitParameter(IParameter parameter) { }
    }

    static class Program
    {
        private static readonly object SnapshotLock = new object();
        private static string CachedSnapshotJson = "{}";
        private static volatile bool KeepRunning = true;

        static int Main(string[] args)
        {
            bool onceMode = false;
            int port = 8085;

            if (args != null)
            {
                for (int i = 0; i < args.Length; i++)
                {
                    if (string.Equals(args[i], "--once", StringComparison.OrdinalIgnoreCase))
                    {
                        onceMode = true;
                    }
                    else if (string.Equals(args[i], "--port", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                    {
                        int parsed;
                        if (int.TryParse(args[i + 1], out parsed) && parsed >= 1024 && parsed <= 65535)
                        {
                            port = parsed;
                        }
                        i++;
                    }
                }
            }

            Computer computer = new Computer
            {
                IsCpuEnabled = true,
                IsGpuEnabled = true,
                IsMemoryEnabled = true,
                IsMotherboardEnabled = true,
                IsControllerEnabled = true,
                IsNetworkEnabled = true,
                IsStorageEnabled = true,
                IsBatteryEnabled = true,
                IsPsuEnabled = true
            };

            UpdateVisitor visitor = new UpdateVisitor();

            try
            {
                computer.Open();
                // Primeira passagem inicializa contadores de delta (clock, throughput, carga)
                computer.Accept(visitor);
                if (onceMode)
                {
                    Thread.Sleep(250);
                    computer.Accept(visitor);
                    string json = BuildSnapshotJson(computer);
                    Console.OutputEncoding = Encoding.UTF8;
                    Console.WriteLine(json);
                    return 0;
                }

                // Modo servidor loopback-only (http://127.0.0.1:<port>/telemetry.json)
                lock (SnapshotLock)
                {
                    CachedSnapshotJson = BuildSnapshotJson(computer);
                }

                Thread poller = new Thread(new ThreadStart(delegate
                {
                    while (KeepRunning)
                    {
                        try
                        {
                            Thread.Sleep(3000);
                            if (!KeepRunning) break;
                            computer.Accept(visitor);
                            string snap = BuildSnapshotJson(computer);
                            lock (SnapshotLock)
                            {
                                CachedSnapshotJson = snap;
                            }
                        }
                        catch { }
                    }
                }));
                poller.IsBackground = true;
                poller.Start();

                Console.CancelKeyPress += delegate(object sender, ConsoleCancelEventArgs e)
                {
                    e.Cancel = true;
                    KeepRunning = false;
                };

                using (HttpListener listener = new HttpListener())
                {
                    listener.Prefixes.Add(string.Format("http://127.0.0.1:{0}/", port));
                    listener.Start();

                    while (KeepRunning)
                    {
                        IAsyncResult ar = listener.BeginGetContext(null, null);
                        while (!ar.AsyncWaitHandle.WaitOne(400))
                        {
                            if (!KeepRunning) break;
                        }
                        if (!KeepRunning) break;

                        HttpListenerContext ctx;
                        try
                        {
                            ctx = listener.EndGetContext(ar);
                        }
                        catch
                        {
                            continue;
                        }

                        HandleRequest(ctx);
                    }
                }
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("NetPulseHardwareProbe erro: " + ex.Message);
                return 1;
            }
            finally
            {
                KeepRunning = false;
                try { computer.Close(); } catch { }
            }

            return 0;
        }

        private static void HandleRequest(HttpListenerContext ctx)
        {
            try
            {
                string path = (ctx.Request.Url != null ? ctx.Request.Url.AbsolutePath : "/").ToLowerInvariant();
                string payload;
                int statusCode = 200;

                if (path == "/health")
                {
                    payload = string.Format(
                        "{{\"ok\":true,\"is_admin\":{0},\"server_time_utc\":\"{1}\"}}",
                        IsRunningAsAdmin() ? "true" : "false",
                        DateTime.UtcNow.ToString("o")
                    );
                }
                else if (path == "/telemetry.json" || path == "/data.json" || path == "/")
                {
                    lock (SnapshotLock)
                    {
                        payload = CachedSnapshotJson;
                    }
                }
                else
                {
                    statusCode = 404;
                    payload = "{\"error\":\"Not found\"}";
                }

                byte[] buffer = Encoding.UTF8.GetBytes(payload);
                ctx.Response.StatusCode = statusCode;
                ctx.Response.ContentType = "application/json; charset=utf-8";
                ctx.Response.ContentLength64 = buffer.Length;
                ctx.Response.OutputStream.Write(buffer, 0, buffer.Length);
                ctx.Response.OutputStream.Close();
            }
            catch { }
        }

        private static bool IsRunningAsAdmin()
        {
            try
            {
                using (WindowsIdentity id = WindowsIdentity.GetCurrent())
                {
                    WindowsPrincipal principal = new WindowsPrincipal(id);
                    return principal.IsInRole(WindowsBuiltInRole.Administrator);
                }
            }
            catch
            {
                return false;
            }
        }

        private static string BuildSnapshotJson(Computer computer)
        {
            StringBuilder sb = new StringBuilder(16384);
            sb.Append('{');
            sb.Append("\"source\":\"librehardwaremonitor_lib\",");
            sb.Append("\"lhm_version\":");
            AppendJsonString(sb, typeof(Computer).Assembly.GetName().Version != null ? typeof(Computer).Assembly.GetName().Version.ToString() : "0.9.6");
            sb.Append(',');
            sb.Append("\"is_admin\":");
            sb.Append(IsRunningAsAdmin() ? "true" : "false");
            sb.Append(',');
            sb.Append("\"collected_at_utc\":");
            AppendJsonString(sb, DateTime.UtcNow.ToString("o"));
            sb.Append(',');
            sb.Append("\"hostname\":");
            AppendJsonString(sb, Environment.MachineName);
            sb.Append(',');
            sb.Append("\"os_version\":");
            AppendJsonString(sb, Environment.OSVersion.VersionString);
            sb.Append(',');
            sb.Append("\"uptime_sec\":");
            sb.Append((long)(Environment.TickCount & Int32.MaxValue) / 1000L);
            sb.Append(",\"hardware\":[");

            bool firstHw = true;
            foreach (IHardware hw in computer.Hardware)
            {
                AppendHardwareItem(sb, hw, null, ref firstHw);
            }

            sb.Append("]}");
            return sb.ToString();
        }

        private static void AppendHardwareItem(StringBuilder sb, IHardware hw, string parentName, ref bool firstHw)
        {
            if (!firstHw) sb.Append(',');
            firstHw = false;

            sb.Append('{');
            sb.Append("\"name\":");
            AppendJsonString(sb, hw.Name ?? "");
            sb.Append(",\"hardware_type\":");
            AppendJsonString(sb, hw.HardwareType.ToString());
            sb.Append(",\"identifier\":");
            AppendJsonString(sb, hw.Identifier != null ? hw.Identifier.ToString() : "");
            sb.Append(",\"parent\":");
            if (parentName != null) AppendJsonString(sb, parentName);
            else sb.Append("null");

            sb.Append(",\"sensors\":[");
            bool firstSensor = true;
            foreach (ISensor sensor in hw.Sensors)
            {
                if (!firstSensor) sb.Append(',');
                firstSensor = false;

                sb.Append('{');
                sb.Append("\"name\":");
                AppendJsonString(sb, sensor.Name ?? "");
                sb.Append(",\"sensor_type\":");
                AppendJsonString(sb, sensor.SensorType.ToString());
                sb.Append(",\"identifier\":");
                AppendJsonString(sb, sensor.Identifier != null ? sensor.Identifier.ToString() : "");
                sb.Append(",\"value\":");
                AppendNullableFloat(sb, sensor.Value);
                sb.Append(",\"min\":");
                AppendNullableFloat(sb, sensor.Min);
                sb.Append(",\"max\":");
                AppendNullableFloat(sb, sensor.Max);
                sb.Append('}');
            }
            sb.Append("]}");

            foreach (IHardware sub in hw.SubHardware)
            {
                AppendHardwareItem(sb, sub, hw.Name, ref firstHw);
            }
        }

        private static void AppendNullableFloat(StringBuilder sb, float? val)
        {
            if (!val.HasValue || float.IsNaN(val.Value) || float.IsInfinity(val.Value))
            {
                sb.Append("null");
                return;
            }
            sb.Append(Math.Round(val.Value, 2).ToString(CultureInfo.InvariantCulture));
        }

        private static void AppendJsonString(StringBuilder sb, string value)
        {
            sb.Append('"');
            if (!string.IsNullOrEmpty(value))
            {
                for (int i = 0; i < value.Length; i++)
                {
                    char c = value[i];
                    switch (c)
                    {
                        case '"': sb.Append("\\\""); break;
                        case '\\': sb.Append("\\\\"); break;
                        case '\b': sb.Append("\\b"); break;
                        case '\f': sb.Append("\\f"); break;
                        case '\n': sb.Append("\\n"); break;
                        case '\r': sb.Append("\\r"); break;
                        case '\t': sb.Append("\\t"); break;
                        default:
                            if (c < 32)
                            {
                                sb.AppendFormat("\\u{0:X4}", (int)c);
                            }
                            else
                            {
                                sb.Append(c);
                            }
                            break;
                    }
                }
            }
            sb.Append('"');
        }
    }
}
