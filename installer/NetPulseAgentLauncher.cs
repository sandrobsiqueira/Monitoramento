using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

namespace NetPulseLocalAgent
{
    static class Program
    {
        private const string MutexName = "Local\\NetPulseLocalAgentAppMutex";
        private const string StartupRegPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private const string StartupRegValue = "NetPulseLocalAgent";

        [STAThread]
        static void Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            bool startMinimized = false;
            bool openConfigOnStart = false;
            if (args != null)
            {
                foreach (string arg in args)
                {
                    if (string.Equals(arg, "--minimized", StringComparison.OrdinalIgnoreCase) ||
                        string.Equals(arg, "/minimized", StringComparison.OrdinalIgnoreCase))
                    {
                        startMinimized = true;
                    }
                    else if (string.Equals(arg, "--config", StringComparison.OrdinalIgnoreCase))
                    {
                        openConfigOnStart = true;
                    }
                }
            }

            bool createdNew;
            using (Mutex mutex = new Mutex(true, MutexName, out createdNew))
            {
                if (!createdNew)
                {
                    if (!startMinimized)
                    {
                        int existingPort = ReadActivePort();
                        string url = "http://localhost:" + existingPort + (openConfigOnStart ? "/?config=1" : "");
                        BrowserHelper.OpenAppWindowMaximized(url, GetBrowserProfileDir());
                    }
                    return;
                }

                try
                {
                    Application.Run(new AgentTrayContext(startMinimized, openConfigOnStart));
                }
                catch (Exception ex)
                {
                    MessageBox.Show(
                        "Ocorreu um erro inesperado ao iniciar o System Monitor (NetPulse Agent):\n\n" + ex.Message,
                        "System Monitor — Erro",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                }
            }
        }

        public static string GetAppRootDir()
        {
            string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string dir = Path.Combine(localAppData, "NetPulse Local Agent");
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
            string dir = Path.Combine(GetAppRootDir(), "browser-profile");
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
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(StartupRegPath, false))
                {
                    if (key == null) return false;
                    object val = key.GetValue(StartupRegValue);
                    return val != null && !string.IsNullOrEmpty(val.ToString());
                }
            }
            catch
            {
                return false;
            }
        }

        public static void SetStartupEnabled(bool enabled)
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.CreateSubKey(StartupRegPath))
                {
                    if (key == null) return;
                    if (enabled)
                    {
                        // Inicia sempre minimizado na bandeja do Windows no boot
                        key.SetValue(StartupRegValue, "\"" + Application.ExecutablePath + "\" --minimized");
                    }
                    else
                    {
                        key.DeleteValue(StartupRegValue, false);
                    }
                }
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    "Não foi possível alterar a inicialização automática com o Windows:\n" + ex.Message,
                    "System Monitor",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Warning
                );
            }
        }
    }

    static class BrowserHelper
    {
        private static string FindChromiumBrowser()
        {
            string programFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            string programFilesX86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
            string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);

            string[] candidates = new string[]
            {
                Path.Combine(programFilesX86, @"Microsoft\Edge\Application\msedge.exe"),
                Path.Combine(programFiles, @"Microsoft\Edge\Application\msedge.exe"),
                Path.Combine(localAppData, @"Microsoft\Edge\Application\msedge.exe"),
                Path.Combine(programFiles, @"Google\Chrome\Application\chrome.exe"),
                Path.Combine(programFilesX86, @"Google\Chrome\Application\chrome.exe"),
                Path.Combine(localAppData, @"Google\Chrome\Application\chrome.exe")
            };

            foreach (string path in candidates)
            {
                if (!string.IsNullOrEmpty(path) && File.Exists(path))
                {
                    return path;
                }
            }
            return null;
        }

        public static void OpenAppWindowMaximized(string url, string profileDir)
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
            try
            {
                Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
            }
            catch { }
        }
    }

    class AgentTrayContext : ApplicationContext
    {
        private readonly NotifyIcon trayIcon;
        private readonly ToolStripMenuItem startupItem;
        private readonly ToolStripMenuItem statusItem;
        private readonly object logLock = new object();
        private readonly bool launchMinimized;
        private readonly bool launchConfig;

        private Process agentProcess;
        private System.Threading.Timer lhmWatchdogTimer;
        private DateTime lastLhmRestartAttempt = DateTime.MinValue;
        private int activePort = 3010;
        private bool isShuttingDown = false;

        public AgentTrayContext(bool startMinimized, bool openConfigOnStart)
        {
            launchMinimized = startMinimized;
            launchConfig = openConfigOnStart;

            Icon appIcon = LoadAppIcon();
            ContextMenuStrip menu = new ContextMenuStrip();

            ToolStripMenuItem openMonitorItem = new ToolStripMenuItem("Abrir System Monitor");
            openMonitorItem.Font = new Font(openMonitorItem.Font, FontStyle.Bold);
            openMonitorItem.Click += delegate { OpenMonitor(false); };

            ToolStripMenuItem configServerItem = new ToolStripMenuItem("Configurar Servidor Local");
            configServerItem.Click += delegate { OpenMonitor(true); };

            statusItem = new ToolStripMenuItem("Iniciando System Monitor (porta 3010)...");
            statusItem.Enabled = false;

            ToolStripMenuItem lhmStartItem = new ToolStripMenuItem("Iniciar Sensores (LibreHardwareMonitor)");
            lhmStartItem.Click += delegate { ThreadPool.QueueUserWorkItem(delegate { EnsureLibreHardwareMonitorRunning(true); }); };

            ToolStripMenuItem firewallItem = new ToolStripMenuItem("Aplicar Regras de Firewall (Windows)");
            firewallItem.Click += delegate { RunFirewallScript(); };

            ToolStripMenuItem openDataItem = new ToolStripMenuItem("Abrir Pasta de Dados");
            openDataItem.Click += delegate { OpenFolder(Program.GetDataDir()); };

            ToolStripMenuItem openLogItem = new ToolStripMenuItem("Abrir Log do Agente");
            openLogItem.Click += delegate { OpenLogFile(); };

            startupItem = new ToolStripMenuItem("Iniciar com o Windows (minimizado)");
            startupItem.CheckOnClick = true;
            startupItem.Checked = Program.IsStartupEnabled();
            startupItem.Click += delegate
            {
                Program.SetStartupEnabled(startupItem.Checked);
                startupItem.Checked = Program.IsStartupEnabled();
            };

            ToolStripMenuItem restartItem = new ToolStripMenuItem("Reiniciar Agente");
            restartItem.Click += delegate { RestartAgentAsync(); };

            ToolStripMenuItem exitItem = new ToolStripMenuItem("Sair");
            exitItem.Click += delegate { ShutdownAndExit(); };

            menu.Items.Add(openMonitorItem);
            menu.Items.Add(configServerItem);
            menu.Items.Add(statusItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(lhmStartItem);
            menu.Items.Add(firewallItem);
            menu.Items.Add(openDataItem);
            menu.Items.Add(openLogItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(startupItem);
            menu.Items.Add(restartItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(exitItem);

            trayIcon = new NotifyIcon();
            trayIcon.Icon = appIcon;
            trayIcon.Text = "System Monitor — Iniciando...";
            trayIcon.ContextMenuStrip = menu;
            trayIcon.Visible = true;
            trayIcon.DoubleClick += delegate { OpenMonitor(false); };

            Application.ApplicationExit += delegate { StopAgent(); };

            Thread bootThread = new Thread(new ThreadStart(delegate
            {
                EnsureLibreHardwareMonitorRunning(true);
                StartLhmWatchdog();
                bool started = StartAgentAndWait();
                if (started && !isShuttingDown && !launchMinimized)
                {
                    OpenMonitor(launchConfig);
                }
            }));
            bootThread.IsBackground = true;
            bootThread.Start();
        }

        private bool IsLhmResponding()
        {
            return CheckHealth("http://127.0.0.1:8085/data.json");
        }

        private void StartLhmWatchdog()
        {
            try
            {
                if (lhmWatchdogTimer != null) lhmWatchdogTimer.Dispose();
                lhmWatchdogTimer = new System.Threading.Timer(
                    delegate
                    {
                        if (!isShuttingDown) EnsureLibreHardwareMonitorRunning(false);
                    },
                    null,
                    30000,
                    30000
                );
            }
            catch { }
        }

        private void EnsureLibreHardwareMonitorRunning(bool force)
        {
            try
            {
                if (IsLhmResponding()) return;
                if (!force && (DateTime.UtcNow - lastLhmRestartAttempt).TotalSeconds < 60) return;
                lastLhmRestartAttempt = DateTime.UtcNow;

                // 1. Tenta disparar a Tarefa Agendada elevada (sem UAC)
                try
                {
                    ProcessStartInfo taskPsi = new ProcessStartInfo("schtasks.exe", "/Run /TN \"NetPulse_LibreHardwareMonitor\"");
                    taskPsi.CreateNoWindow = true;
                    taskPsi.UseShellExecute = false;
                    taskPsi.WindowStyle = ProcessWindowStyle.Hidden;
                    Process tp = Process.Start(taskPsi);
                    if (tp != null) tp.WaitForExit(3000);
                    Thread.Sleep(1800);
                    if (IsLhmResponding())
                    {
                        AppendLog("LibreHardwareMonitor iniciado via Tarefa Agendada (127.0.0.1:8085).");
                        return;
                    }
                }
                catch { }

                // 2. Fallback: inicia o LibreHardwareMonitor.exe embutido em modo oculto
                string lhmDir = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "tools", "LibreHardwareMonitor");
                string lhmExe = Path.Combine(lhmDir, "LibreHardwareMonitor.exe");
                if (File.Exists(lhmExe))
                {
                    try
                    {
                        ProcessStartInfo lhmPsi = new ProcessStartInfo(lhmExe);
                        lhmPsi.WorkingDirectory = lhmDir;
                        lhmPsi.UseShellExecute = false;
                        lhmPsi.CreateNoWindow = true;
                        lhmPsi.WindowStyle = ProcessWindowStyle.Hidden;
                        Process.Start(lhmPsi);
                        AppendLog("LibreHardwareMonitor embutido disparado em modo silencioso.");
                    }
                    catch (Exception ex)
                    {
                        AppendLog("Aviso: não foi possível iniciar LibreHardwareMonitor diretamente (" + ex.Message + "); usando fallback WMI/psutil.");
                    }
                }
            }
            catch { }
        }

        private Icon LoadAppIcon()
        {
            try
            {
                string icoPath = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "icon.ico");
                if (File.Exists(icoPath)) return new Icon(icoPath);
            }
            catch { }

            try
            {
                return Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            }
            catch
            {
                return SystemIcons.Application;
            }
        }

        private string GetAgentUrl(bool openConfig)
        {
            return "http://localhost:" + activePort + (openConfig ? "/?config=1" : "");
        }

        private void OpenMonitor(bool openConfig)
        {
            BrowserHelper.OpenAppWindowMaximized(GetAgentUrl(openConfig), Program.GetBrowserProfileDir());
        }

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

        private void RunFirewallScript()
        {
            try
            {
                string scriptPath = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "configure-firewall.ps1");
                if (!File.Exists(scriptPath))
                {
                    MessageBox.Show(
                        "Script configure-firewall.ps1 não encontrado na pasta de instalação.",
                        "System Monitor — Firewall",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Warning
                    );
                    return;
                }
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = "powershell.exe";
                psi.Arguments = "-NoProfile -ExecutionPolicy Bypass -File \"" + scriptPath + "\"";
                psi.UseShellExecute = true;
                psi.Verb = "runas";
                Process.Start(psi);
            }
            catch { }
        }

        private int FindAvailablePort(int preferredPort)
        {
            for (int port = preferredPort; port < preferredPort + 50; port++)
            {
                TcpListener listener = null;
                try
                {
                    listener = new TcpListener(IPAddress.Loopback, port);
                    listener.Start();
                    listener.Stop();
                    return port;
                }
                catch
                {
                    if (listener != null)
                    {
                        try { listener.Stop(); } catch { }
                    }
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

        private void UpdateTrayStatus(string tooltip, string menuLabel)
        {
            try
            {
                if (trayIcon.ContextMenuStrip != null && trayIcon.ContextMenuStrip.InvokeRequired)
                {
                    trayIcon.ContextMenuStrip.BeginInvoke(new Action(delegate
                    {
                        trayIcon.Text = tooltip.Length > 63 ? tooltip.Substring(0, 63) : tooltip;
                        statusItem.Text = menuLabel;
                    }));
                }
                else
                {
                    trayIcon.Text = tooltip.Length > 63 ? tooltip.Substring(0, 63) : tooltip;
                    statusItem.Text = menuLabel;
                }
            }
            catch { }
        }

        private bool StartAgentAndWait()
        {
            StopAgent();

            string baseDir = AppDomain.CurrentDomain.BaseDirectory;
            string nodeExe = Path.Combine(baseDir, "server", "runtime", "node.exe");
            string serverScript = Path.Combine(baseDir, "server", "server.cjs");
            string distDir = Path.Combine(baseDir, "dist");
            string nodeModulesDir = Path.Combine(baseDir, "server", "node_modules");
            string dataDir = Program.GetDataDir();

            if (!File.Exists(nodeExe) || !File.Exists(serverScript))
            {
                AppendLog("ERRO: Arquivos do agente não encontrados em " + baseDir);
                MessageBox.Show(
                    "Os arquivos internos do System Monitor não foram encontrados.\n\nReinstale o aplicativo cliente.",
                    "System Monitor — Instalação Incompleta",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                ShutdownAndExit();
                return false;
            }

            activePort = FindAvailablePort(3010);
            try { File.WriteAllText(Program.GetPortFilePath(), activePort.ToString()); } catch { }

            AppendLog("Iniciando System Monitor (NETPULSE_MODE=agent) na porta " + activePort + "...");
            UpdateTrayStatus("System Monitor — Iniciando...", "Iniciando na porta " + activePort + "...");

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
            psi.EnvironmentVariables["PORT"] = activePort.ToString();
            psi.EnvironmentVariables["NETPULSE_DATA_DIR"] = dataDir;
            psi.EnvironmentVariables["NETPULSE_DIST_DIR"] = distDir;
            psi.EnvironmentVariables["NODE_PATH"] = nodeModulesDir;

            try
            {
                agentProcess = new Process();
                agentProcess.StartInfo = psi;
                agentProcess.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e)
                {
                    if (!string.IsNullOrEmpty(e.Data)) AppendLog("[OUT] " + e.Data);
                };
                agentProcess.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e)
                {
                    if (!string.IsNullOrEmpty(e.Data)) AppendLog("[ERR] " + e.Data);
                };

                agentProcess.Start();
                agentProcess.BeginOutputReadLine();
                agentProcess.BeginErrorReadLine();
            }
            catch (Exception ex)
            {
                AppendLog("Falha ao iniciar runtime Node do agente: " + ex.Message);
                ShutdownAndExit();
                return false;
            }

            DateTime deadline = DateTime.UtcNow.AddSeconds(25);
            string healthUrl = "http://127.0.0.1:" + activePort + "/api/auth/status";

            while (DateTime.UtcNow < deadline && !isShuttingDown)
            {
                if (agentProcess == null || agentProcess.HasExited)
                {
                    AppendLog("O processo do System Monitor encerrou inesperadamente.");
                    ShutdownAndExit();
                    return false;
                }

                if (CheckHealth(healthUrl))
                {
                    AppendLog("System Monitor online na porta " + activePort);
                    UpdateTrayStatus(
                        "System Monitor — Ativo (porta " + activePort + ")",
                        "System Monitor ativo em localhost:" + activePort
                    );
                    if (launchMinimized)
                    {
                        trayIcon.ShowBalloonTip(
                            3000,
                            "System Monitor em segundo plano",
                            "Coleta e envio de telemetria ativos (porta " + activePort + "). Clique na bandeja para abrir.",
                            ToolTipIcon.Info
                        );
                    }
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
                req.Timeout = 1000;
                req.ReadWriteTimeout = 1000;
                using (HttpWebResponse res = (HttpWebResponse)req.GetResponse())
                {
                    return ((int)res.StatusCode >= 200 && (int)res.StatusCode < 500);
                }
            }
            catch
            {
                return false;
            }
        }

        private void RestartAgentAsync()
        {
            Thread t = new Thread(new ThreadStart(delegate
            {
                bool ok = StartAgentAndWait();
                if (ok && !isShuttingDown && !launchMinimized)
                {
                    OpenMonitor(false);
                }
            }));
            t.IsBackground = true;
            t.Start();
        }

        private void StopAgent()
        {
            if (agentProcess != null)
            {
                try
                {
                    if (!agentProcess.HasExited)
                    {
                        int pid = agentProcess.Id;
                        try { agentProcess.Kill(); } catch { }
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
                try { agentProcess.Dispose(); } catch { }
                agentProcess = null;
            }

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
            try
            {
                if (lhmWatchdogTimer != null)
                {
                    lhmWatchdogTimer.Dispose();
                    lhmWatchdogTimer = null;
                }
            }
            catch { }
            StopAgent();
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
