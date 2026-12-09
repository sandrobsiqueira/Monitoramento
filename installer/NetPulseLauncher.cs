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

namespace NetPulseLocal
{
    static class Program
    {
        private const string MutexName = "Local\\NetPulseLocalDesktopAppMutex";
        private const string StartupRegPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private const string StartupRegValue = "NetPulseLocal";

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
                    Application.Run(new NetPulseTrayContext(headlessMode));
                }
                catch (Exception ex)
                {
                    MessageBox.Show(
                        "Ocorreu um erro inesperado ao iniciar o NetPulse Local:\n\n" + ex.Message,
                        "NetPulse Local — Erro",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                }
            }
        }

        public static string GetAppRootDir()
        {
            string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string dir = Path.Combine(localAppData, "NetPulse Local");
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
            return Path.Combine(GetDataDir(), "netpulse-desktop.log");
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
            return 3000;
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
                        key.SetValue(StartupRegValue, "\"" + Application.ExecutablePath + "\" --headless");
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
                    "NetPulse Local",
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
                        "--app=\"{0}\" --user-data-dir=\"{1}\" --window-size=1360,860 --no-first-run --no-default-browser-check",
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

    class NetPulseTrayContext : ApplicationContext
    {
        private readonly NotifyIcon trayIcon;
        private readonly ToolStripMenuItem startupItem;
        private readonly ToolStripMenuItem statusItem;
        private readonly object logLock = new object();

        private Process serverProcess;
        private int activePort = 3000;
        private bool isShuttingDown = false;
        private readonly bool startHeadless;

        public NetPulseTrayContext(bool headless)
        {
            startHeadless = headless;
            Icon appIcon = LoadAppIcon();

            ContextMenuStrip menu = new ContextMenuStrip();

            ToolStripMenuItem openAppItem = new ToolStripMenuItem("Abrir NetPulse Local");
            openAppItem.Font = new Font(openAppItem.Font, FontStyle.Bold);
            openAppItem.Click += delegate { OpenApp(); };

            ToolStripMenuItem openBrowserItem = new ToolStripMenuItem("Abrir no Navegador Padrão");
            openBrowserItem.Click += delegate { BrowserHelper.OpenDefaultBrowser(GetServerUrl()); };

            statusItem = new ToolStripMenuItem("Iniciando servidor local...");
            statusItem.Enabled = false;

            ToolStripMenuItem openDataItem = new ToolStripMenuItem("Abrir Pasta de Dados (SQLite)");
            openDataItem.Click += delegate { OpenFolder(Program.GetDataDir()); };

            ToolStripMenuItem openLogItem = new ToolStripMenuItem("Abrir Log do Servidor");
            openLogItem.Click += delegate { OpenLogFile(); };

            startupItem = new ToolStripMenuItem("Iniciar com o Windows");
            startupItem.CheckOnClick = true;
            startupItem.Checked = Program.IsStartupEnabled();
            startupItem.Click += delegate
            {
                Program.SetStartupEnabled(startupItem.Checked);
                startupItem.Checked = Program.IsStartupEnabled();
            };

            ToolStripMenuItem restartItem = new ToolStripMenuItem("Reiniciar Servidor Local");
            restartItem.Click += delegate { RestartServerAsync(); };

            ToolStripMenuItem exitItem = new ToolStripMenuItem("Encerrar NetPulse Local");
            exitItem.Click += delegate { ShutdownAndExit(); };

            menu.Items.Add(openAppItem);
            menu.Items.Add(openBrowserItem);
            menu.Items.Add(statusItem);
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
            trayIcon.Text = "NetPulse Local — Iniciando...";
            trayIcon.ContextMenuStrip = menu;
            trayIcon.Visible = true;
            trayIcon.DoubleClick += delegate { OpenApp(); };

            Application.ApplicationExit += delegate { StopServer(); };

            Thread bootThread = new Thread(new ThreadStart(delegate
            {
                bool started = StartServerAndWait();
                if (started && !isShuttingDown && !startHeadless)
                {
                    OpenApp();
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
                if (File.Exists(icoPath))
                {
                    return new Icon(icoPath);
                }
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

        private string GetServerUrl()
        {
            return "http://localhost:" + activePort;
        }

        private void OpenApp()
        {
            BrowserHelper.OpenAppWindow(GetServerUrl(), Program.GetBrowserProfileDir());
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

        private int FindAvailablePort(int preferredPort)
        {
            for (int port = preferredPort; port < preferredPort + 100; port++)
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

        private bool StartServerAndWait()
        {
            StopServer();

            string baseDir = AppDomain.CurrentDomain.BaseDirectory;
            string nodeExe = Path.Combine(baseDir, "server", "runtime", "node.exe");
            string serverScript = Path.Combine(baseDir, "server", "server.cjs");
            string distDir = Path.Combine(baseDir, "dist");
            string nodeModulesDir = Path.Combine(baseDir, "server", "node_modules");
            string dataDir = Program.GetDataDir();

            if (!File.Exists(nodeExe) || !File.Exists(serverScript))
            {
                AppendLog("ERRO: Arquivos do servidor não encontrados em " + baseDir);
                MessageBox.Show(
                    "Os arquivos do servidor do NetPulse Local não foram encontrados.\n\nReinstale o aplicativo para corrigir a instalação.",
                    "NetPulse Local — Instalação Incompleta",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                ShutdownAndExit();
                return false;
            }

            activePort = FindAvailablePort(3000);
            try { File.WriteAllText(Program.GetPortFilePath(), activePort.ToString()); } catch { }

            AppendLog("Iniciando servidor NetPulse Local na porta " + activePort + "...");
            UpdateTrayStatus("NetPulse Local — Iniciando...", "Iniciando na porta " + activePort + "...");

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
            psi.EnvironmentVariables["PORT"] = activePort.ToString();
            psi.EnvironmentVariables["NETPULSE_DATA_DIR"] = dataDir;
            psi.EnvironmentVariables["NETPULSE_DIST_DIR"] = distDir;
            psi.EnvironmentVariables["NODE_PATH"] = nodeModulesDir;

            try
            {
                serverProcess = new Process();
                serverProcess.StartInfo = psi;
                serverProcess.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e)
                {
                    if (!string.IsNullOrEmpty(e.Data)) AppendLog("[OUT] " + e.Data);
                };
                serverProcess.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e)
                {
                    if (!string.IsNullOrEmpty(e.Data)) AppendLog("[ERR] " + e.Data);
                };

                serverProcess.Start();
                serverProcess.BeginOutputReadLine();
                serverProcess.BeginErrorReadLine();
            }
            catch (Exception ex)
            {
                AppendLog("Falha ao iniciar node.exe: " + ex.Message);
                MessageBox.Show(
                    "Não foi possível iniciar o servidor interno do NetPulse Local:\n\n" + ex.Message,
                    "NetPulse Local — Erro ao Iniciar",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                ShutdownAndExit();
                return false;
            }

            DateTime deadline = DateTime.UtcNow.AddSeconds(25);
            string healthUrl = "http://127.0.0.1:" + activePort + "/api/auth/status";

            while (DateTime.UtcNow < deadline && !isShuttingDown)
            {
                if (serverProcess == null || serverProcess.HasExited)
                {
                    AppendLog("O servidor encerrou inesperadamente durante a inicialização.");
                    MessageBox.Show(
                        "O servidor local encerrou inesperadamente ao iniciar.\n\nConsulte o log em:\n" + Program.GetLogFilePath(),
                        "NetPulse Local — Erro",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                    ShutdownAndExit();
                    return false;
                }

                if (CheckHealth(healthUrl))
                {
                    AppendLog("Servidor online e pronto em http://localhost:" + activePort);
                    UpdateTrayStatus(
                        "NetPulse Local — Ativo (porta " + activePort + ")",
                        "Servidor ativo em localhost:" + activePort
                    );
                    trayIcon.ShowBalloonTip(
                        3000,
                        "NetPulse Local em execução",
                        "Monitoramento ativo na porta " + activePort + ". Clique no ícone da bandeja para abrir.",
                        ToolTipIcon.Info
                    );
                    return true;
                }

                Thread.Sleep(250);
            }

            if (!isShuttingDown)
            {
                AppendLog("Timeout aguardando servidor responder na porta " + activePort);
                MessageBox.Show(
                    "O servidor local demorou demais para responder.\n\nVerifique o arquivo de log:\n" + Program.GetLogFilePath(),
                    "NetPulse Local — Tempo Esgotado",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Warning
                );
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

        private void RestartServerAsync()
        {
            Thread t = new Thread(new ThreadStart(delegate
            {
                bool ok = StartServerAndWait();
                if (ok && !isShuttingDown)
                {
                    OpenApp();
                }
            }));
            t.IsBackground = true;
            t.Start();
        }

        private void StopServer()
        {
            if (serverProcess != null)
            {
                try
                {
                    if (!serverProcess.HasExited)
                    {
                        int pid = serverProcess.Id;
                        try { serverProcess.Kill(); } catch { }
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
                try { serverProcess.Dispose(); } catch { }
                serverProcess = null;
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
            StopServer();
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
