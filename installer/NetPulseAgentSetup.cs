using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

namespace NetPulseAgentSetup
{
    static class Program
    {
        [STAThread]
        static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new AgentSetupForm());
        }
    }

    class AgentSetupForm : Form
    {
        private const string AppName = "System Monitor (NetPulse Agent)";
        private const string FolderName = "NetPulse Local Agent";
        private const string Publisher = "Sandro B. Siqueira";
        private const string UninstallRegPath = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\NetPulseLocalAgent";
        private const string StartupRegPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private const string StartupRegValue = "NetPulseLocalAgent";

        private readonly string appVersion;
        private TextBox txtInstallDir;
        private TextBox txtServerHost;
        private TextBox txtServerPort;
        private Button btnBrowse;
        private CheckBox chkDesktopShortcut;
        private CheckBox chkStartMenuShortcut;
        private CheckBox chkStartWithWindows;
        private CheckBox chkInstallLhmTask;
        private CheckBox chkConfigureFirewall;
        private CheckBox chkLaunchMinimizedAfter;
        private ProgressBar progressBar;
        private Label lblStatus;
        private Button btnInstall;
        private Button btnCancel;
        private bool isInstalling = false;
        private bool installCompleted = false;

        public AgentSetupForm()
        {
            appVersion = GetAppVersion();
            InitializeUi();
        }

        private string GetAppVersion()
        {
            try
            {
                object[] attrs = Assembly.GetExecutingAssembly()
                    .GetCustomAttributes(typeof(AssemblyInformationalVersionAttribute), false);
                if (attrs != null && attrs.Length > 0)
                {
                    string v = ((AssemblyInformationalVersionAttribute)attrs[0]).InformationalVersion;
                    if (!string.IsNullOrEmpty(v)) return v;
                }
                Version ver = Assembly.GetExecutingAssembly().GetName().Version;
                if (ver != null) return string.Format("{0}.{1}.{2}", ver.Major, ver.Minor, ver.Build);
            }
            catch { }
            return "1.1.9.5";
        }

        private void InitializeUi()
        {
            this.Text = string.Format("Instalador — {0} v{1}", AppName, appVersion);
            this.Size = new Size(590, 590);
            this.FormBorderStyle = FormBorderStyle.FixedDialog;
            this.MaximizeBox = false;
            this.MinimizeBox = true;
            this.StartPosition = FormStartPosition.CenterScreen;
            this.BackColor = Color.FromArgb(248, 250, 252);
            this.Font = new Font("Segoe UI", 9.5F, FontStyle.Regular);

            try { this.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

            Panel header = new Panel();
            header.Dock = DockStyle.Top;
            header.Height = 90;
            header.BackColor = Color.FromArgb(15, 23, 42);
            this.Controls.Add(header);

            Panel accentBar = new Panel();
            accentBar.Dock = DockStyle.Bottom;
            accentBar.Height = 3;
            accentBar.BackColor = Color.FromArgb(14, 165, 233);
            header.Controls.Add(accentBar);

            PictureBox picIcon = new PictureBox();
            picIcon.Size = new Size(46, 46);
            picIcon.Location = new Point(22, 20);
            picIcon.SizeMode = PictureBoxSizeMode.StretchImage;
            try
            {
                Icon ic = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
                if (ic != null) picIcon.Image = ic.ToBitmap();
            }
            catch { }
            header.Controls.Add(picIcon);

            Label lblTitle = new Label();
            lblTitle.Text = string.Format("System Monitor — Agente Cliente v{0}", appVersion);
            lblTitle.ForeColor = Color.White;
            lblTitle.Font = new Font("Segoe UI", 13F, FontStyle.Bold);
            lblTitle.AutoSize = true;
            lblTitle.Location = new Point(82, 18);
            header.Controls.Add(lblTitle);

            Label lblSub = new Label();
            lblSub.Text = "Telemetria de Hardware em Tempo Real (Porta 3010) + Envio ao Servidor NetPulse";
            lblSub.ForeColor = Color.FromArgb(148, 163, 184);
            lblSub.Font = new Font("Segoe UI", 8.6F, FontStyle.Regular);
            lblSub.AutoSize = true;
            lblSub.Location = new Point(84, 48);
            header.Controls.Add(lblSub);

            // Install Dir
            Label lblDir = new Label();
            lblDir.Text = "Pasta de instalação:";
            lblDir.Font = new Font("Segoe UI", 9F, FontStyle.Bold);
            lblDir.ForeColor = Color.FromArgb(30, 41, 59);
            lblDir.AutoSize = true;
            lblDir.Location = new Point(24, 108);
            this.Controls.Add(lblDir);

            string defaultDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Programs",
                FolderName
            );

            txtInstallDir = new TextBox();
            txtInstallDir.Text = defaultDir;
            txtInstallDir.Location = new Point(24, 130);
            txtInstallDir.Size = new Size(416, 26);
            this.Controls.Add(txtInstallDir);

            btnBrowse = new Button();
            btnBrowse.Text = "Procurar...";
            btnBrowse.Location = new Point(448, 129);
            btnBrowse.Size = new Size(96, 27);
            btnBrowse.Click += delegate { BrowseFolder(); };
            this.Controls.Add(btnBrowse);

            // Server Target Config
            Label lblServer = new Label();
            lblServer.Text = "Servidor NetPulse Local (IP / Hostname e Porta):";
            lblServer.Font = new Font("Segoe UI", 9F, FontStyle.Bold);
            lblServer.ForeColor = Color.FromArgb(30, 41, 59);
            lblServer.AutoSize = true;
            lblServer.Location = new Point(24, 170);
            this.Controls.Add(lblServer);

            txtServerHost = new TextBox();
            txtServerHost.Text = "127.0.0.1";
            txtServerHost.Location = new Point(24, 192);
            txtServerHost.Size = new Size(396, 26);
            this.Controls.Add(txtServerHost);

            txtServerPort = new TextBox();
            txtServerPort.Text = "3000";
            txtServerPort.Location = new Point(428, 192);
            txtServerPort.Size = new Size(116, 26);
            this.Controls.Add(txtServerPort);

            // Options
            chkDesktopShortcut = new CheckBox();
            chkDesktopShortcut.Text = "Criar atalho do System Monitor na Área de Trabalho (abre maximizado)";
            chkDesktopShortcut.Checked = true;
            chkDesktopShortcut.AutoSize = true;
            chkDesktopShortcut.Location = new Point(26, 232);
            this.Controls.Add(chkDesktopShortcut);

            chkStartMenuShortcut = new CheckBox();
            chkStartMenuShortcut.Text = "Criar atalho no Menu Iniciar";
            chkStartMenuShortcut.Checked = true;
            chkStartMenuShortcut.AutoSize = true;
            chkStartMenuShortcut.Location = new Point(26, 258);
            this.Controls.Add(chkStartMenuShortcut);

            chkStartWithWindows = new CheckBox();
            chkStartWithWindows.Text = "Iniciar com o Windows minimizado na bandeja (--minimized)";
            chkStartWithWindows.Checked = true;
            chkStartWithWindows.AutoSize = true;
            chkStartWithWindows.Location = new Point(26, 284);
            this.Controls.Add(chkStartWithWindows);

            chkInstallLhmTask = new CheckBox();
            chkInstallLhmTask.Text = "Instalar e iniciar LibreHardwareMonitor silenciosamente (porta 8085, sem UAC)";
            chkInstallLhmTask.Checked = true;
            chkInstallLhmTask.AutoSize = true;
            chkInstallLhmTask.Location = new Point(26, 310);
            this.Controls.Add(chkInstallLhmTask);

            chkConfigureFirewall = new CheckBox();
            chkConfigureFirewall.Text = "Configurar Firewall do Windows (TCP 443, 3000, 3010, 8085 loopback, UDP 161, ICMPv4)";
            chkConfigureFirewall.Checked = true;
            chkConfigureFirewall.AutoSize = true;
            chkConfigureFirewall.Location = new Point(26, 336);
            this.Controls.Add(chkConfigureFirewall);

            chkLaunchMinimizedAfter = new CheckBox();
            chkLaunchMinimizedAfter.Text = "Iniciar System Monitor minimizado na bandeja ao concluir";
            chkLaunchMinimizedAfter.Checked = true;
            chkLaunchMinimizedAfter.AutoSize = true;
            chkLaunchMinimizedAfter.Location = new Point(26, 362);
            this.Controls.Add(chkLaunchMinimizedAfter);

            // Progress
            lblStatus = new Label();
            lblStatus.Text = "Pronto para instalar o NetPulseLocalAgent.exe (porta 3010) + LibreHardwareMonitor.";
            lblStatus.ForeColor = Color.FromArgb(71, 85, 105);
            lblStatus.Font = new Font("Segoe UI", 8.5F, FontStyle.Regular);
            lblStatus.Location = new Point(24, 412);
            lblStatus.Size = new Size(530, 20);
            this.Controls.Add(lblStatus);

            progressBar = new ProgressBar();
            progressBar.Location = new Point(24, 436);
            progressBar.Size = new Size(530, 18);
            progressBar.Minimum = 0;
            progressBar.Maximum = 100;
            this.Controls.Add(progressBar);

            // Footer
            Panel footerLine = new Panel();
            footerLine.BackColor = Color.FromArgb(226, 232, 240);
            footerLine.Location = new Point(0, 480);
            footerLine.Size = new Size(590, 1);
            this.Controls.Add(footerLine);

            Label lblCopyright = new Label();
            lblCopyright.Text = "© 2026 Desenvolvido por Sandro B. Siqueira";
            lblCopyright.ForeColor = Color.FromArgb(100, 116, 139);
            lblCopyright.Font = new Font("Segoe UI", 8F, FontStyle.Regular);
            lblCopyright.AutoSize = true;
            lblCopyright.Location = new Point(24, 502);
            this.Controls.Add(lblCopyright);

            btnCancel = new Button();
            btnCancel.Text = "Cancelar";
            btnCancel.Location = new Point(358, 494);
            btnCancel.Size = new Size(92, 30);
            btnCancel.Click += delegate { if (!isInstalling) this.Close(); };
            this.Controls.Add(btnCancel);

            btnInstall = new Button();
            btnInstall.Text = "Instalar";
            btnInstall.BackColor = Color.FromArgb(2, 132, 199);
            btnInstall.ForeColor = Color.White;
            btnInstall.FlatStyle = FlatStyle.Flat;
            btnInstall.FlatAppearance.BorderSize = 0;
            btnInstall.Font = new Font("Segoe UI", 9.5F, FontStyle.Bold);
            btnInstall.Location = new Point(458, 494);
            btnInstall.Size = new Size(96, 30);
            btnInstall.Click += delegate { OnInstallClick(); };
            this.Controls.Add(btnInstall);

            this.FormClosing += delegate(object sender, FormClosingEventArgs e)
            {
                if (isInstalling) e.Cancel = true;
            };
        }

        private void BrowseFolder()
        {
            using (FolderBrowserDialog fbd = new FolderBrowserDialog())
            {
                fbd.Description = "Selecione a pasta de instalação do System Monitor (NetPulse Agent):";
                fbd.SelectedPath = txtInstallDir.Text;
                if (fbd.ShowDialog(this) == DialogResult.OK && !string.IsNullOrEmpty(fbd.SelectedPath))
                {
                    string selected = fbd.SelectedPath;
                    if (!selected.EndsWith(FolderName, StringComparison.OrdinalIgnoreCase))
                    {
                        selected = Path.Combine(selected, FolderName);
                    }
                    txtInstallDir.Text = selected;
                }
            }
        }

        private void OnInstallClick()
        {
            if (installCompleted)
            {
                string exePath = Path.Combine(txtInstallDir.Text.Trim(), "NetPulseLocalAgent.exe");
                if (chkLaunchMinimizedAfter.Checked && File.Exists(exePath))
                {
                    try
                    {
                        Process.Start(new ProcessStartInfo(exePath, "--minimized")
                        {
                            WorkingDirectory = txtInstallDir.Text.Trim(),
                            UseShellExecute = true
                        });
                    }
                    catch { }
                }
                this.Close();
                return;
            }

            string targetDir = txtInstallDir.Text.Trim();
            string serverHost = txtServerHost.Text.Trim();
            int serverPort = 3000;
            if (string.IsNullOrEmpty(targetDir))
            {
                MessageBox.Show("Informe uma pasta válida para a instalação.", AppName, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            if (string.IsNullOrEmpty(serverHost)) serverHost = "127.0.0.1";
            if (!int.TryParse(txtServerPort.Text.Trim(), out serverPort) || serverPort < 1 || serverPort > 65535)
            {
                serverPort = 3000;
            }

            bool createDesktop = chkDesktopShortcut.Checked;
            bool createStartMenu = chkStartMenuShortcut.Checked;
            bool enableStartup = chkStartWithWindows.Checked;
            bool installLhmTask = chkInstallLhmTask.Checked;
            bool runFirewall = chkConfigureFirewall.Checked;

            SetUiBusy(true);

            Thread worker = new Thread(new ThreadStart(delegate
            {
                try
                {
                    UpdateProgress(5, "Encerrando instâncias anteriores do agente...");
                    StopRunningProcesses(targetDir);

                    if (!Directory.Exists(targetDir)) Directory.CreateDirectory(targetDir);

                    UpdateProgress(12, "Extraindo arquivos do System Monitor...");
                    long totalBytes = ExtractPayloadWithProgress(targetDir);

                    UpdateProgress(84, "Gravando configuração inicial do servidor NetPulse...");
                    WriteInitialAgentServerConfig(serverHost, serverPort);

                    string exePath = Path.Combine(targetDir, "NetPulseLocalAgent.exe");
                    string uninstallerPath = Path.Combine(targetDir, "UninstallNetPulseAgent.exe");
                    string iconPath = Path.Combine(targetDir, "icon.ico");
                    string fwScriptPath = Path.Combine(targetDir, "configure-firewall.ps1");
                    string lhmScriptPath = Path.Combine(targetDir, "setup-lhm-task.ps1");

                    UpdateProgress(88, "Criando atalhos no Windows...");
                    if (createDesktop)
                    {
                        string desktopLnk = Path.Combine(
                            Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
                            "System Monitor (NetPulse).lnk"
                        );
                        CreateShortcut(desktopLnk, exePath, targetDir, iconPath, "System Monitor — NetPulse Local Agent");
                    }

                    if (createStartMenu)
                    {
                        string startFolder = Path.Combine(
                            Environment.GetFolderPath(Environment.SpecialFolder.Programs),
                            FolderName
                        );
                        if (!Directory.Exists(startFolder)) Directory.CreateDirectory(startFolder);

                        CreateShortcut(
                            Path.Combine(startFolder, "System Monitor.lnk"),
                            exePath,
                            targetDir,
                            iconPath,
                            "Abrir System Monitor"
                        );
                        CreateShortcut(
                            Path.Combine(startFolder, "Desinstalar System Monitor.lnk"),
                            uninstallerPath,
                            targetDir,
                            iconPath,
                            "Desinstalar System Monitor (NetPulse Agent)"
                        );
                    }

                    if ((runFirewall && File.Exists(fwScriptPath)) || (installLhmTask && File.Exists(lhmScriptPath)))
                    {
                        UpdateProgress(92, "Configurando Firewall e Tarefa Agendada do LibreHardwareMonitor (HIGHEST)...");
                        try
                        {
                            StringBuilder cmd = new StringBuilder();
                            if (runFirewall && File.Exists(fwScriptPath))
                            {
                                cmd.Append("& '").Append(fwScriptPath.Replace("'", "''")).Append("' -Silent; ");
                            }
                            if (installLhmTask && File.Exists(lhmScriptPath))
                            {
                                cmd.Append("& '").Append(lhmScriptPath.Replace("'", "''")).Append("' -InstallDir '").Append(targetDir.Replace("'", "''")).Append("' -Silent");
                            }

                            ProcessStartInfo adminPsi = new ProcessStartInfo();
                            adminPsi.FileName = "powershell.exe";
                            adminPsi.Arguments = "-NoProfile -ExecutionPolicy Bypass -Command \"" + cmd.ToString() + "\"";
                            adminPsi.UseShellExecute = true;
                            adminPsi.Verb = "runas";
                            adminPsi.WindowStyle = ProcessWindowStyle.Hidden;
                            Process adminProc = Process.Start(adminPsi);
                            if (adminProc != null) adminProc.WaitForExit(25000);
                        }
                        catch { }
                    }

                    UpdateProgress(96, "Registrando aplicativo no Windows...");
                    RegisterInWindows(targetDir, exePath, uninstallerPath, iconPath, totalBytes, enableStartup);

                    UpdateProgress(100, "Instalação concluída com sucesso!");

                    this.BeginInvoke(new Action(delegate
                    {
                        isInstalling = false;
                        installCompleted = true;
                        btnInstall.Enabled = true;
                        btnInstall.Text = "Concluir";
                        btnCancel.Enabled = false;
                        chkLaunchMinimizedAfter.Enabled = true;
                    }));
                }
                catch (Exception ex)
                {
                    this.BeginInvoke(new Action(delegate
                    {
                        isInstalling = false;
                        SetUiBusy(false);
                        lblStatus.Text = "Erro durante a instalação.";
                        MessageBox.Show("Erro na instalação:\n\n" + ex.Message, AppName, MessageBoxButtons.OK, MessageBoxIcon.Error);
                    }));
                }
            }));
            worker.IsBackground = true;
            worker.Start();
        }

        private void WriteInitialAgentServerConfig(string host, int port)
        {
            try
            {
                string dataDir = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "NetPulse Local Agent",
                    "data"
                );
                if (!Directory.Exists(dataDir)) Directory.CreateDirectory(dataDir);
                string cfgPath = Path.Combine(dataDir, "agent-server-config.json");
                string safeHost = host.Replace("\\", "\\\\").Replace("\"", "\\\"");
                string json = "{\n" +
                    "  \"enabled\": true,\n" +
                    "  \"protocol\": \"http\",\n" +
                    "  \"server_host\": \"" + safeHost + "\",\n" +
                    "  \"server_port\": " + port + ",\n" +
                    "  \"api_key\": \"\",\n" +
                    "  \"interval_sec\": 5,\n" +
                    "  \"asset_id\": null,\n" +
                    "  \"updated_at\": \"" + DateTime.UtcNow.ToString("o") + "\"\n" +
                    "}\n";
                File.WriteAllText(cfgPath, json, Encoding.UTF8);
            }
            catch { }
        }

        private void SetUiBusy(bool busy)
        {
            isInstalling = busy;
            txtInstallDir.Enabled = !busy;
            txtServerHost.Enabled = !busy;
            txtServerPort.Enabled = !busy;
            btnBrowse.Enabled = !busy;
            chkDesktopShortcut.Enabled = !busy;
            chkStartMenuShortcut.Enabled = !busy;
            chkStartWithWindows.Enabled = !busy;
            chkInstallLhmTask.Enabled = !busy;
            chkConfigureFirewall.Enabled = !busy;
            chkLaunchMinimizedAfter.Enabled = !busy;
            btnInstall.Enabled = !busy;
            btnCancel.Enabled = !busy;
        }

        private void UpdateProgress(int percent, string message)
        {
            if (percent < 0) percent = 0;
            if (percent > 100) percent = 100;
            try
            {
                this.BeginInvoke(new Action(delegate
                {
                    progressBar.Value = percent;
                    lblStatus.Text = message;
                }));
            }
            catch { }
        }

        private void StopRunningProcesses(string targetDir)
        {
            foreach (Process p in Process.GetProcessesByName("NetPulseLocalAgent"))
            {
                try { p.Kill(); p.WaitForExit(3000); } catch { }
            }
            foreach (Process p in Process.GetProcessesByName("LibreHardwareMonitor"))
            {
                try
                {
                    string exePath = p.MainModule != null ? p.MainModule.FileName : "";
                    if (!string.IsNullOrEmpty(exePath) &&
                        exePath.StartsWith(targetDir, StringComparison.OrdinalIgnoreCase))
                    {
                        p.Kill();
                        p.WaitForExit(3000);
                    }
                }
                catch { }
            }
            foreach (Process p in Process.GetProcessesByName("node"))
            {
                try
                {
                    string exePath = p.MainModule != null ? p.MainModule.FileName : "";
                    if (!string.IsNullOrEmpty(exePath) &&
                        exePath.StartsWith(targetDir, StringComparison.OrdinalIgnoreCase))
                    {
                        p.Kill();
                        p.WaitForExit(3000);
                    }
                }
                catch { }
            }
            Thread.Sleep(300);
        }

        private long ExtractPayloadWithProgress(string targetDir)
        {
            long totalExtractedBytes = 0;
            string fullTargetDir = Path.GetFullPath(targetDir);
            Stream zipStream = Assembly.GetExecutingAssembly().GetManifestResourceStream("NetPulseAgentPayload.zip");
            if (zipStream == null)
            {
                string externalZip = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "agent-payload.zip");
                zipStream = File.OpenRead(externalZip);
            }

            using (zipStream)
            using (ZipArchive archive = new ZipArchive(zipStream, ZipArchiveMode.Read))
            {
                int totalEntries = archive.Entries.Count;
                int processed = 0;
                foreach (ZipArchiveEntry entry in archive.Entries)
                {
                    string entryPath = entry.FullName.Replace('/', '\\');
                    string destPath = Path.GetFullPath(Path.Combine(fullTargetDir, entryPath));
                    if (!destPath.StartsWith(fullTargetDir, StringComparison.OrdinalIgnoreCase)) continue;

                    if (string.IsNullOrEmpty(entry.Name) || entryPath.EndsWith("\\"))
                    {
                        if (!Directory.Exists(destPath)) Directory.CreateDirectory(destPath);
                    }
                    else
                    {
                        string parentDir = Path.GetDirectoryName(destPath);
                        if (!string.IsNullOrEmpty(parentDir) && !Directory.Exists(parentDir)) Directory.CreateDirectory(parentDir);
                        entry.ExtractToFile(destPath, true);
                        totalExtractedBytes += entry.Length;
                    }
                    processed++;
                    if (totalEntries > 0 && (processed % 5 == 0 || processed == totalEntries))
                    {
                        int pct = 12 + (int)((processed * 70.0) / totalEntries);
                        UpdateProgress(pct, string.Format("Extraindo arquivos ({0}/{1})...", processed, totalEntries));
                    }
                }
            }
            return totalExtractedBytes;
        }

        private void CreateShortcut(string shortcutPath, string targetPath, string workingDir, string iconPath, string description)
        {
            Type shellType = Type.GetTypeFromProgID("WScript.Shell");
            if (shellType == null) return;
            object shell = Activator.CreateInstance(shellType);
            object shortcut = shellType.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { shortcutPath });
            Type scType = shortcut.GetType();
            scType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, shortcut, new object[] { targetPath });
            scType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, shortcut, new object[] { workingDir });
            scType.InvokeMember("Description", BindingFlags.SetProperty, null, shortcut, new object[] { description });
            if (File.Exists(iconPath))
            {
                scType.InvokeMember("IconLocation", BindingFlags.SetProperty, null, shortcut, new object[] { iconPath + ",0" });
            }
            scType.InvokeMember("Save", BindingFlags.InvokeMethod, null, shortcut, null);
        }

        private void RegisterInWindows(string installDir, string exePath, string uninstallerPath, string iconPath, long totalBytes, bool enableStartup)
        {
            using (RegistryKey key = Registry.CurrentUser.CreateSubKey(UninstallRegPath))
            {
                if (key != null)
                {
                    key.SetValue("DisplayName", AppName);
                    key.SetValue("DisplayVersion", appVersion);
                    key.SetValue("Publisher", Publisher);
                    key.SetValue("DisplayIcon", iconPath);
                    key.SetValue("InstallLocation", installDir);
                    key.SetValue("UninstallString", "\"" + uninstallerPath + "\"");
                    key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                    key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                    key.SetValue("EstimatedSize", (int)Math.Max(1024, totalBytes / 1024), RegistryValueKind.DWord);
                }
            }

            using (RegistryKey runKey = Registry.CurrentUser.CreateSubKey(StartupRegPath))
            {
                if (runKey != null)
                {
                    if (enableStartup)
                    {
                        runKey.SetValue(StartupRegValue, "\"" + exePath + "\" --minimized");
                    }
                    else
                    {
                        runKey.DeleteValue(StartupRegValue, false);
                    }
                }
            }
        }
    }
}
