using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

namespace NetPulseClientAgent
{
    static class Program
    {
        private const string MutexName = "Global\\NetPulseClientAgentAppMutex";
        private const string StartupRegPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private const string StartupRegValue = "NetPulseClientAgent";

        [STAThread]
        static void Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            bool headlessMode = false;
            if (args != null)
            {
                foreach (string arg in args)
                {
                    if (string.Equals(arg, "--headless", StringComparison.OrdinalIgnoreCase) ||
                        string.Equals(arg, "--minimized", StringComparison.OrdinalIgnoreCase) ||
                        string.Equals(arg, "--background", StringComparison.OrdinalIgnoreCase))
                    {
                        headlessMode = true;
                    }
                }
            }

            bool createdNew;
            using (Mutex mutex = new Mutex(true, MutexName, out createdNew))
            {
                if (!createdNew)
                {
                    if (!headlessMode)
                    {
                        int existingPort = ReadActivePort();
                        BrowserHelper.OpenAppWindow("http://localhost:" + existingPort, GetBrowserProfileDir());
                    }
                    return;
                }

                try
                {
                    Application.Run(new AgentTrayContext(headlessMode));
                }
                catch (Exception ex)
                {
                    MessageBox.Show(
                        "Ocorreu um erro inesperado ao iniciar o NetPulse Client Agent:\n\n" + ex.Message,
                        "NetPulse Client Agent — Erro",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                }
            }
        }

        public static bool IsRunningAsAdmin()
        {
            try
            {
                using (WindowsIdentity id = WindowsIdentity.GetCurrent())
                {
                    return new WindowsPrincipal(id).IsInRole(WindowsBuiltInRole.Administrator);
                }
            }
            catch { return false; }
        }

        public static bool IsPortableMode()
        {
            try
            {
                string baseDir = Path.GetFullPath(AppDomain.CurrentDomain.BaseDirectory).TrimEnd('\\');
                string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles).TrimEnd('\\');
                string pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86).TrimEnd('\\');
                bool inPf = !string.IsNullOrEmpty(pf) && baseDir.StartsWith(pf, StringComparison.OrdinalIgnoreCase);
                bool inPf86 = !string.IsNullOrEmpty(pf86) && baseDir.StartsWith(pf86, StringComparison.OrdinalIgnoreCase);
                return !inPf && !inPf86;
            }
            catch { return false; }
        }

        private static bool CanWriteDataDir(string rootDir)
        {
            try
            {
                string dataDir = Path.Combine(rootDir, "data");
                if (!Directory.Exists(dataDir)) Directory.CreateDirectory(dataDir);
                string testFile = Path.Combine(dataDir, ".write_test_" + Process.GetCurrentProcess().Id);
                File.WriteAllText(testFile, "ok");
                File.Delete(testFile);

                foreach (string existingName in new string[] { "netpulse.db", "netpulse-agent.log" })
                {
                    string existingPath = Path.Combine(dataDir, existingName);
                    if (File.Exists(existingPath))
                    {
                        using (FileStream fs = new FileStream(existingPath, FileMode.Open, FileAccess.ReadWrite, FileShare.ReadWrite))
                        {
                        }
                    }
                }
                return true;
            }
            catch
            {
                return false;
            }
        }

        public static string GetAppRootDir()
        {
            // Versão portátil fora de Arquivos de Programas: armazena dados na própria pasta local
            if (IsPortableMode())
            {
                string portableRoot = AppDomain.CurrentDomain.BaseDirectory;
                if (CanWriteDataDir(portableRoot)) return portableRoot;
            }

            // Versão instalada: usa ProgramData se o banco/log forem graváveis pelo usuário atual
            try
            {
                string programData = Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData);
                string sharedDir = Path.Combine(programData, "NetPulse Client Agent");
                if (CanWriteDataDir(sharedDir)) return sharedDir;
            }
            catch { }

            string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string dir = Path.Combine(localAppData, "NetPulse Client Agent");
            if (!Directory.Exists(dir)) Directory.CreateDirectory(dir);
            return dir;
        }

        public static string GetDataDir()
        {
            string dir = Path.Combine(GetAppRootDir(), "data");
            if (!Directory.Exists(dir)) Directory.CreateDirectory(dir);
            return dir;
        }

        public static string GetBrowserProfileDir()
        {
            string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string dir = Path.Combine(localAppData, "NetPulse Client Agent", "browser-profile");
            if (!Directory.Exists(dir)) Directory.CreateDirectory(dir);
            return dir;
        }

        public static string GetPortFilePath()
        {
            return Path.Combine(GetDataDir(), "active-port.txt");
        }

        public static string GetLogFilePath()
        {
            return Path.Combine(GetDataDir(), "netpulse-agent.log");
        }

        public static int ReadActivePort()
        {
            try
            {
                string portFile = GetPortFilePath();
                if (File.Exists(portFile))
                {
                    int parsed;
                    if (int.TryParse(File.ReadAllText(portFile).Trim(), out parsed) && parsed > 0)
                    {
                        return parsed;
                    }
                }
            }
            catch { }
            return 3010;
        }

        public static bool IsStartupEnabled()
        {
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo("schtasks.exe", "/Query /TN \"NetPulseClientAgent\"")
                {
                    CreateNoWindow = true,
                    UseShellExecute = false,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true
                };
                using (Process p = Process.Start(psi))
                {
                    if (p != null)
                    {
                        p.WaitForExit(2000);
                        if (p.ExitCode == 0) return true;
                    }
                }
            }
            catch { }

            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(StartupRegPath, false))
                {
                    if (key == null) return false;
                    object val = key.GetValue(StartupRegValue);
                    return val != null && !string.IsNullOrEmpty(val.ToString());
                }
            }
            catch { return false; }
        }

        public static void SetStartupEnabled(bool enabled)
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.CreateSubKey(StartupRegPath))
                {
                    if (key != null)
                    {
                        if (enabled)
                        {
                            key.SetValue(StartupRegValue, "\"" + Application.ExecutablePath + "\" --minimized");
                        }
                        else
                        {
                            key.DeleteValue(StartupRegValue, false);
                        }
                    }
                }
            }
            catch { }
        }
    }

    static class BrowserHelper
    {
        private static string FindChromiumBrowser()
        {
            string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            string pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
            string lad = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string[] candidates = new string[]
            {
                Path.Combine(pf86, @"Microsoft\Edge\Application\msedge.exe"),
                Path.Combine(pf, @"Microsoft\Edge\Application\msedge.exe"),
                Path.Combine(lad, @"Microsoft\Edge\Application\msedge.exe"),
                Path.Combine(pf, @"Google\Chrome\Application\chrome.exe"),
                Path.Combine(pf86, @"Google\Chrome\Application\chrome.exe"),
                Path.Combine(lad, @"Google\Chrome\Application\chrome.exe")
            };
            foreach (string path in candidates)
            {
                if (!string.IsNullOrEmpty(path) && File.Exists(path)) return path;
            }
            return null;
        }

        public static void OpenAppWindow(string url, string profileDir)
        {
            try
            {
                string browserPath = FindChromiumBrowser();
                if (!string.IsNullOrEmpty(browserPath))
                {
                    ProcessStartInfo psi = new ProcessStartInfo();
                    psi.FileName = browserPath;
                    psi.Arguments = string.Format(
                        "--app=\"{0}\" --user-data-dir=\"{1}\" --start-maximized --no-first-run --no-default-browser-check",
                        url,
                        profileDir
                    );
                    psi.UseShellExecute = false;
                    Process.Start(psi);
                    return;
                }
            }
            catch { }
            OpenDefaultBrowser(url);
        }

        public static void OpenDefaultBrowser(string url)
        {
            try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); } catch { }
        }
    }

    class AgentTrayContext : ApplicationContext
    {
        private readonly NotifyIcon trayIcon;
        private readonly ToolStripMenuItem startupItem;
        private readonly ToolStripMenuItem statusItem;
        private readonly ToolStripMenuItem hwStatusItem;
        private readonly object logLock = new object();
        private readonly bool startHeadless;

        private Process serverProcess;
        private Process hwProbeProcess;
        private int activePort = 3010;
        private int activeHwPort = 8085;
        private bool isShuttingDown = false;
        private string lastServerError = "";

        public AgentTrayContext(bool headless)
        {
            startHeadless = headless;
            Icon appIcon = LoadAppIcon();

            ContextMenuStrip menu = new ContextMenuStrip();

            ToolStripMenuItem openAppItem = new ToolStripMenuItem("Abrir Dashboard do Cliente");
            openAppItem.Font = new Font(openAppItem.Font, FontStyle.Bold);
            openAppItem.Click += delegate { OpenApp(); };

            ToolStripMenuItem openBrowserItem = new ToolStripMenuItem("Abrir no Navegador Padrão");
            openBrowserItem.Click += delegate { BrowserHelper.OpenDefaultBrowser(GetServerUrl()); };

            statusItem = new ToolStripMenuItem("Iniciando NetPulse Client Agent...");
            statusItem.Enabled = false;

            hwStatusItem = new ToolStripMenuItem("LibreHardwareMonitor: inicializando...");
            hwStatusItem.Enabled = false;

            ToolStripMenuItem openDataItem = new ToolStripMenuItem("Abrir Pasta de Dados");
            openDataItem.Click += delegate { OpenFolder(Program.GetDataDir()); };

            ToolStripMenuItem openLogItem = new ToolStripMenuItem("Abrir Log do Agente");
            openLogItem.Click += delegate { OpenLogFile(); };

            startupItem = new ToolStripMenuItem("Iniciar em Segundo Plano com o Windows");
            startupItem.CheckOnClick = true;
            startupItem.Checked = Program.IsStartupEnabled();
            startupItem.Click += delegate
            {
                Program.SetStartupEnabled(startupItem.Checked);
                startupItem.Checked = Program.IsStartupEnabled();
            };

            ToolStripMenuItem restartItem = new ToolStripMenuItem("Reiniciar Agente e Sensores");
            restartItem.Click += delegate { RestartAsync(); };

            ToolStripMenuItem exitItem = new ToolStripMenuItem("Encerrar NetPulse Client Agent");
            exitItem.Click += delegate { ShutdownAndExit(); };

            menu.Items.Add(openAppItem);
            menu.Items.Add(openBrowserItem);
            menu.Items.Add(statusItem);
            menu.Items.Add(hwStatusItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(openDataItem);
            menu.Items.Add(openLogItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(startupItem);
            menu.Items.Add(restartItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(exitItem);

            trayIcon = new NotifyIcon();
            trayIcon.Icon = appIcon;
            trayIcon.Text = "NetPulse Client Agent — Iniciando...";
            trayIcon.ContextMenuStrip = menu;
            trayIcon.Visible = true;
            trayIcon.DoubleClick += delegate { OpenApp(); };

            Application.ApplicationExit += delegate { StopProcesses(); };

            Thread bootThread = new Thread(new ThreadStart(delegate
            {
                bool started = StartAllAndWait();
                if (started && !isShuttingDown)
                {
                    if (!startHeadless)
                    {
                        OpenApp();
                    }
                }
                else if (!isShuttingDown)
                {
                    StopProcesses();
                    if (!startHeadless)
                    {
                        string detail = string.IsNullOrEmpty(lastServerError)
                            ? "Verifique o arquivo de log em:\n" + Program.GetLogFilePath()
                            : lastServerError + "\n\nLog: " + Program.GetLogFilePath();
                        MessageBox.Show(
                            "Não foi possível iniciar o NetPulse Client Agent:\n\n" + detail,
                            "NetPulse Client Agent — Erro de Inicialização",
                            MessageBoxButtons.OK,
                            MessageBoxIcon.Error
                        );
                    }
                    ShutdownAndExit();
                }
            }));
            bootThread.IsBackground = true;
            bootThread.Start();
        }

        private Icon LoadAppIcon()
        {
            try
            {
                string icoPath = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "icon.ico");
                if (File.Exists(icoPath)) return new Icon(icoPath);
            }
            catch { }
            try { return Icon.ExtractAssociatedIcon(Application.ExecutablePath); }
            catch { return SystemIcons.Application; }
        }

        private string GetServerUrl() { return "http://localhost:" + activePort; }
        private void OpenApp() { BrowserHelper.OpenAppWindow(GetServerUrl(), Program.GetBrowserProfileDir()); }

        private void OpenFolder(string path)
        {
            try
            {
                if (!Directory.Exists(path)) Directory.CreateDirectory(path);
                Process.Start(new ProcessStartInfo("explorer.exe", "\"" + path + "\"") { UseShellExecute = true });
            }
            catch { }
        }

        private void OpenLogFile()
        {
            try
            {
                string logPath = Program.GetLogFilePath();
                if (!File.Exists(logPath)) File.WriteAllText(logPath, "");
                Process.Start(new ProcessStartInfo("notepad.exe", "\"" + logPath + "\"") { UseShellExecute = true });
            }
            catch { }
        }

        private bool IsPortFreeOnAddress(IPAddress address, int port)
        {
            TcpListener listener = null;
            try
            {
                listener = new TcpListener(address, port);
                listener.Start();
                listener.Stop();
                return true;
            }
            catch
            {
                if (listener != null) { try { listener.Stop(); } catch { } }
                return false;
            }
        }

        private int FindAvailablePort(int preferredPort)
        {
            for (int port = preferredPort; port < preferredPort + 100; port++)
            {
                bool freeV4Any = IsPortFreeOnAddress(IPAddress.Any, port);
                bool freeV4Loop = freeV4Any && IsPortFreeOnAddress(IPAddress.Loopback, port);
                bool freeV6 = !Socket.OSSupportsIPv6 || IsPortFreeOnAddress(IPAddress.IPv6Any, port);
                if (freeV4Any && freeV4Loop && freeV6)
                {
                    return port;
                }
            }
            return preferredPort;
        }

        private void AppendLog(string line)
        {
            if (string.IsNullOrEmpty(line)) return;
            lock (logLock)
            {
                try
                {
                    string logPath = Program.GetLogFilePath();
                    FileInfo fi = new FileInfo(logPath);
                    if (fi.Exists && fi.Length > 2 * 1024 * 1024)
                    {
                        File.WriteAllText(logPath, "[Log rotacionado automaticamente]\r\n", Encoding.UTF8);
                    }
                    File.AppendAllText(
                        logPath,
                        string.Format("[{0:yyyy-MM-dd HH:mm:ss}] {1}\r\n", DateTime.Now, line),
                        Encoding.UTF8
                    );
                }
                catch { }
            }
        }

        private void UpdateTray(string tooltip, string srvText, string hwText)
        {
            try
            {
                Action apply = delegate
                {
                    trayIcon.Text = tooltip.Length > 63 ? tooltip.Substring(0, 63) : tooltip;
                    statusItem.Text = srvText;
                    if (!string.IsNullOrEmpty(hwText)) hwStatusItem.Text = hwText;
                };
                if (trayIcon.ContextMenuStrip != null && trayIcon.ContextMenuStrip.InvokeRequired)
                {
                    trayIcon.ContextMenuStrip.BeginInvoke(apply);
                }
                else
                {
                    apply();
                }
            }
            catch { }
        }

        private void StartHardwareProbe(string baseDir)
        {
            string probeExe = Path.Combine(baseDir, "hardware", "NetPulseHardwareProbe.exe");
            if (!File.Exists(probeExe))
            {
                AppendLog("[HW] NetPulseHardwareProbe.exe não encontrado em " + probeExe);
                UpdateTray(trayIcon.Text, statusItem.Text, "LibreHardwareMonitor: modo CIM fallback");
                return;
            }

            activeHwPort = FindAvailablePort(8085);
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = probeExe;
                psi.Arguments = "--serve --port " + activeHwPort;
                psi.WorkingDirectory = Path.GetDirectoryName(probeExe);
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.WindowStyle = ProcessWindowStyle.Hidden;
                psi.RedirectStandardError = true;

                hwProbeProcess = new Process();
                hwProbeProcess.StartInfo = psi;
                hwProbeProcess.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e)
                {
                    if (!string.IsNullOrEmpty(e.Data)) AppendLog("[HW-ERR] " + e.Data);
                };
                hwProbeProcess.Start();
                hwProbeProcess.BeginErrorReadLine();

                string adminTag = Program.IsRunningAsAdmin() ? "Admin / Total" : "Padrão";
                AppendLog("[HW] LibreHardwareMonitor Probe iniciado em 127.0.0.1:" + activeHwPort + " (" + adminTag + ")");
                UpdateTray(trayIcon.Text, statusItem.Text, "LibreHardwareMonitor: Ativo (" + adminTag + ")");
            }
            catch (Exception ex)
            {
                AppendLog("[HW] Falha ao iniciar NetPulseHardwareProbe: " + ex.Message);
                UpdateTray(trayIcon.Text, statusItem.Text, "LibreHardwareMonitor: erro ao iniciar");
            }
        }

        private bool StartAllAndWait()
        {
            StopProcesses();

            string baseDir = AppDomain.CurrentDomain.BaseDirectory;
            string nodeExe = Path.Combine(baseDir, "server", "runtime", "node.exe");
            string serverScript = Path.Combine(baseDir, "server", "server.cjs");
            string distDir = Path.Combine(baseDir, "dist");
            string nodeModulesDir = Path.Combine(baseDir, "server", "node_modules");
            string probeExe = Path.Combine(baseDir, "hardware", "NetPulseHardwareProbe.exe");
            string dataDir = Program.GetDataDir();

            if (!File.Exists(nodeExe) || !File.Exists(serverScript))
            {
                AppendLog("ERRO: Arquivos do agente não encontrados em " + baseDir);
                ShutdownAndExit();
                return false;
            }

            StartHardwareProbe(baseDir);

            activePort = FindAvailablePort(3010);
            try { File.WriteAllText(Program.GetPortFilePath(), activePort.ToString()); } catch { }

            AppendLog("Iniciando NetPulse Client Agent (NETPULSE_MODE=agent — sem login) na porta " + activePort + "...");
            UpdateTray("NetPulse Client Agent — Iniciando...", "Iniciando na porta " + activePort + "...", null);

            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = nodeExe;
            psi.Arguments = "\"" + serverScript + "\"";
            psi.WorkingDirectory = baseDir;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.WindowStyle = ProcessWindowStyle.Hidden;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            psi.StandardOutputEncoding = Encoding.UTF8;
            psi.StandardErrorEncoding = Encoding.UTF8;

            psi.EnvironmentVariables["NODE_ENV"] = "production";
            psi.EnvironmentVariables["NETPULSE_MODE"] = "agent";
            psi.EnvironmentVariables["NETPULSE_ALLOW_LAN_HTTP"] = "true";
            psi.EnvironmentVariables["NETPULSE_SKIP_SAMPLE_SEED"] = "true";
            psi.EnvironmentVariables["PORT"] = activePort.ToString();
            psi.EnvironmentVariables["NETPULSE_DATA_DIR"] = dataDir;
            psi.EnvironmentVariables["NETPULSE_DIST_DIR"] = distDir;
            psi.EnvironmentVariables["NODE_PATH"] = nodeModulesDir;
            psi.EnvironmentVariables["NETPULSE_LHM_PORT"] = activeHwPort.ToString();
            if (File.Exists(probeExe))
            {
                psi.EnvironmentVariables["NETPULSE_HW_PROBE_PATH"] = probeExe;
            }

            try
            {
                serverProcess = new Process();
                serverProcess.StartInfo = psi;
                serverProcess.OutputDataReceived += delegate(object s, DataReceivedEventArgs e)
                {
                    if (!string.IsNullOrEmpty(e.Data)) AppendLog("[OUT] " + e.Data);
                };
                serverProcess.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e)
                {
                    if (!string.IsNullOrEmpty(e.Data))
                    {
                        lastServerError = e.Data;
                        AppendLog("[ERR] " + e.Data);
                    }
                };
                serverProcess.Start();
                serverProcess.BeginOutputReadLine();
                serverProcess.BeginErrorReadLine();
            }
            catch (Exception ex)
            {
                AppendLog("Falha ao iniciar node.exe: " + ex.Message);
                ShutdownAndExit();
                return false;
            }

            DateTime deadline = DateTime.UtcNow.AddSeconds(25);
            string healthUrl = "http://127.0.0.1:" + activePort + "/api/auth/status";

            while (DateTime.UtcNow < deadline && !isShuttingDown)
            {
                if (serverProcess == null || serverProcess.HasExited)
                {
                    AppendLog("O servidor do agente encerrou inesperadamente.");
                    return false;
                }
                if (CheckHealth(healthUrl))
                {
                    AppendLog("NetPulse Client Agent online em http://localhost:" + activePort);
                    UpdateTray(
                        "NetPulse Client Agent — Ativo (porta " + activePort + ")",
                        "Agente ativo em localhost:" + activePort,
                        null
                    );
                    trayIcon.ShowBalloonTip(
                        3500,
                        "NetPulse Client Agent ativo",
                        startHeadless
                            ? "Executando minimizado na bandeja (porta " + activePort + "). Clique duplo para abrir o Dashboard."
                            : "Monitoramento de Hardware (LibreHardwareMonitor) ativo na porta " + activePort + ".",
                        ToolTipIcon.Info
                    );
                    return true;
                }
                Thread.Sleep(250);
            }
            return false;
        }

        private bool CheckHealth(string url)
        {
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
                req.Method = "GET";
                req.Timeout = 1200;
                req.ReadWriteTimeout = 1200;
                using (HttpWebResponse res = (HttpWebResponse)req.GetResponse())
                {
                    if ((int)res.StatusCode < 200 || (int)res.StatusCode >= 300) return false;
                    using (Stream stream = res.GetResponseStream())
                    {
                        if (stream == null) return false;
                        using (StreamReader reader = new StreamReader(stream, Encoding.UTF8))
                        {
                            string body = reader.ReadToEnd();
                            return body.IndexOf("\"clientAgentMode\":true", StringComparison.OrdinalIgnoreCase) >= 0;
                        }
                    }
                }
            }
            catch { return false; }
        }

        private void RestartAsync()
        {
            Thread t = new Thread(new ThreadStart(delegate
            {
                bool ok = StartAllAndWait();
                if (ok && !isShuttingDown) OpenApp();
            }));
            t.IsBackground = true;
            t.Start();
        }

        private void KillTree(ref Process proc)
        {
            if (proc == null) return;
            try
            {
                if (!proc.HasExited)
                {
                    int pid = proc.Id;
                    try { proc.Kill(); } catch { }
                    try
                    {
                        Process tk = Process.Start(new ProcessStartInfo("taskkill", "/PID " + pid + " /T /F")
                        {
                            CreateNoWindow = true,
                            UseShellExecute = false,
                            WindowStyle = ProcessWindowStyle.Hidden
                        });
                        if (tk != null) tk.WaitForExit(2000);
                    }
                    catch { }
                }
            }
            catch { }
            try { proc.Dispose(); } catch { }
            proc = null;
        }

        private void StopProcesses()
        {
            KillTree(ref serverProcess);
            KillTree(ref hwProbeProcess);
            try
            {
                string portFile = Program.GetPortFilePath();
                if (File.Exists(portFile)) File.Delete(portFile);
            }
            catch { }
        }

        private void ShutdownAndExit()
        {
            if (isShuttingDown) return;
            isShuttingDown = true;
            StopProcesses();
            try
            {
                trayIcon.Visible = false;
                trayIcon.Dispose();
            }
            catch { }
            Application.Exit();
        }
    }
}
