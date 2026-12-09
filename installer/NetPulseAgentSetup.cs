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
        private const string AppName = "NetPulse Client Agent";
        private const string Publisher = "Sandro B. Siqueira";
        private const string UninstallRegPath = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\NetPulseClientAgent";
        private const string TaskName = "NetPulseClientAgent";

        private readonly string appVersion;
        private TextBox txtInstallDir;
        private Button btnBrowse;
        private CheckBox chkDesktopShortcut;
        private CheckBox chkStartMenuShortcut;
        private CheckBox chkStartWithWindows;
        private CheckBox chkConfigureFirewall;
        private CheckBox chkOpenDashboardPort;
        private CheckBox chkLaunchAfter;
        private CheckBox chkEnableCloud;
        private TextBox txtCloudUrl;
        private TextBox txtActivationCode;
        private TextBox txtInstallationName;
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
            }
            catch { }
            return "2.0.1";
        }

        private void InitializeUi()
        {
            this.Text = string.Format("Instalador — {0} v{1}", AppName, appVersion);
            this.Size = new Size(580, 675);
            this.FormBorderStyle = FormBorderStyle.FixedDialog;
            this.MaximizeBox = false;
            this.MinimizeBox = true;
            this.StartPosition = FormStartPosition.CenterScreen;
            this.BackColor = Color.FromArgb(248, 250, 252);
            this.Font = new Font("Segoe UI", 9.2F, FontStyle.Regular);

            try { this.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

            // Header Banner
            Panel header = new Panel();
            header.Dock = DockStyle.Top;
            header.Height = 92;
            header.BackColor = Color.FromArgb(15, 23, 42);
            this.Controls.Add(header);

            Panel accentBar = new Panel();
            accentBar.Dock = DockStyle.Bottom;
            accentBar.Height = 3;
            accentBar.BackColor = Color.FromArgb(14, 165, 233);
            header.Controls.Add(accentBar);

            PictureBox picIcon = new PictureBox();
            picIcon.Size = new Size(48, 48);
            picIcon.Location = new Point(22, 20);
            picIcon.SizeMode = PictureBoxSizeMode.StretchImage;
            picIcon.BackColor = Color.Transparent;
            try
            {
                Icon ic = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
                if (ic != null) picIcon.Image = ic.ToBitmap();
            }
            catch { }
            header.Controls.Add(picIcon);

            Label lblTitle = new Label();
            lblTitle.Text = string.Format("{0}  v{1}", AppName, appVersion);
            lblTitle.ForeColor = Color.White;
            lblTitle.Font = new Font("Segoe UI", 13.5F, FontStyle.Bold);
            lblTitle.AutoSize = true;
            lblTitle.Location = new Point(84, 18);
            header.Controls.Add(lblTitle);

            Label lblSub = new Label();
            lblSub.Text = "Monitoramento Total de Hardware (LibreHardwareMonitor) + Rede Local + Cloud Sync";
            lblSub.ForeColor = Color.FromArgb(148, 163, 184);
            lblSub.Font = new Font("Segoe UI", 8.5F, FontStyle.Regular);
            lblSub.AutoSize = true;
            lblSub.Location = new Point(86, 48);
            header.Controls.Add(lblSub);

            Label lblIntro = new Label();
            lblIntro.Text = "Instala o agente dedicado do cliente com LibreHardwareMonitor integrado, execução automática elevada no Windows e liberação das portas necessárias no Firewall.";
            lblIntro.ForeColor = Color.FromArgb(51, 65, 85);
            lblIntro.Location = new Point(24, 106);
            lblIntro.Size = new Size(520, 36);
            this.Controls.Add(lblIntro);

            // Install Dir
            Label lblDir = new Label();
            lblDir.Text = "Pasta de instalação:";
            lblDir.Font = new Font("Segoe UI", 9F, FontStyle.Bold);
            lblDir.Location = new Point(24, 148);
            lblDir.AutoSize = true;
            this.Controls.Add(lblDir);

            string defaultDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
                AppName
            );

            txtInstallDir = new TextBox();
            txtInstallDir.Text = defaultDir;
            txtInstallDir.Location = new Point(24, 170);
            txtInstallDir.Size = new Size(416, 26);
            this.Controls.Add(txtInstallDir);

            btnBrowse = new Button();
            btnBrowse.Text = "Procurar...";
            btnBrowse.Location = new Point(448, 169);
            btnBrowse.Size = new Size(96, 27);
            btnBrowse.Click += delegate { BrowseFolder(); };
            this.Controls.Add(btnBrowse);

            // Checkboxes
            chkDesktopShortcut = new CheckBox();
            chkDesktopShortcut.Text = "Criar atalho na Área de Trabalho";
            chkDesktopShortcut.Checked = true;
            chkDesktopShortcut.AutoSize = true;
            chkDesktopShortcut.Location = new Point(26, 206);
            this.Controls.Add(chkDesktopShortcut);

            chkStartMenuShortcut = new CheckBox();
            chkStartMenuShortcut.Text = "Criar atalho no Menu Iniciar";
            chkStartMenuShortcut.Checked = true;
            chkStartMenuShortcut.AutoSize = true;
            chkStartMenuShortcut.Location = new Point(270, 206);
            this.Controls.Add(chkStartMenuShortcut);

            chkStartWithWindows = new CheckBox();
            chkStartWithWindows.Text = "Iniciar com o Windows em segundo plano (com privilégios elevados para sensores completos)";
            chkStartWithWindows.Checked = true;
            chkStartWithWindows.AutoSize = true;
            chkStartWithWindows.Location = new Point(26, 232);
            this.Controls.Add(chkStartWithWindows);

            chkConfigureFirewall = new CheckBox();
            chkConfigureFirewall.Text = "Liberar portas no Firewall (HTTPS 443, Servidor Local 3000, Agente 3010, SNMP 161, ICMP)";
            chkConfigureFirewall.Checked = true;
            chkConfigureFirewall.AutoSize = true;
            chkConfigureFirewall.Location = new Point(26, 258);
            this.Controls.Add(chkConfigureFirewall);

            chkOpenDashboardPort = new CheckBox();
            chkOpenDashboardPort.Text = "Liberar porta TCP 3010 na rede local para acesso ao Dashboard do Cliente";
            chkOpenDashboardPort.Checked = true;
            chkOpenDashboardPort.AutoSize = true;
            chkOpenDashboardPort.Location = new Point(46, 282);
            this.Controls.Add(chkOpenDashboardPort);

            chkLaunchAfter = new CheckBox();
            chkLaunchAfter.Text = "Iniciar NetPulse Client Agent minimizado na bandeja do Windows ao concluir";
            chkLaunchAfter.Checked = true;
            chkLaunchAfter.AutoSize = true;
            chkLaunchAfter.Location = new Point(26, 308);
            this.Controls.Add(chkLaunchAfter);

            // Seção de Conexão ao Servidor NetPulse (Cloud HTTPS ou Servidor Local LAN)
            GroupBox grpCloud = new GroupBox();
            grpCloud.Text = "Conexão ao Servidor NetPulse (Cloud HTTPS ou Servidor Local na LAN)";
            grpCloud.Font = new Font("Segoe UI", 8.8F, FontStyle.Bold);
            grpCloud.Location = new Point(24, 340);
            grpCloud.Size = new Size(520, 152);
            this.Controls.Add(grpCloud);

            chkEnableCloud = new CheckBox();
            chkEnableCloud.Text = "Conectar e ativar envio ao servidor automaticamente nesta instalação";
            chkEnableCloud.Font = new Font("Segoe UI", 8.6F, FontStyle.Regular);
            chkEnableCloud.Checked = true;
            chkEnableCloud.AutoSize = true;
            chkEnableCloud.Location = new Point(12, 22);
            chkEnableCloud.CheckedChanged += delegate { UpdateCloudFieldsState(); };
            grpCloud.Controls.Add(chkEnableCloud);

            Label lblCloudUrl = new Label();
            lblCloudUrl.Text = "URL do Servidor:";
            lblCloudUrl.Font = new Font("Segoe UI", 8.5F, FontStyle.Regular);
            lblCloudUrl.Location = new Point(12, 52);
            lblCloudUrl.AutoSize = true;
            grpCloud.Controls.Add(lblCloudUrl);

            txtCloudUrl = new TextBox();
            txtCloudUrl.Text = "";
            txtCloudUrl.Font = new Font("Segoe UI", 8.8F, FontStyle.Regular);
            txtCloudUrl.Location = new Point(160, 49);
            txtCloudUrl.Size = new Size(344, 24);
            grpCloud.Controls.Add(txtCloudUrl);

            Label lblCode = new Label();
            lblCode.Text = "Código de Ativação:";
            lblCode.Font = new Font("Segoe UI", 8.5F, FontStyle.Regular);
            lblCode.Location = new Point(12, 84);
            lblCode.AutoSize = true;
            grpCloud.Controls.Add(lblCode);

            txtActivationCode = new TextBox();
            txtActivationCode.Text = "";
            txtActivationCode.Font = new Font("Consolas", 9F, FontStyle.Regular);
            txtActivationCode.CharacterCasing = CharacterCasing.Upper;
            txtActivationCode.Location = new Point(160, 81);
            txtActivationCode.Size = new Size(344, 24);
            grpCloud.Controls.Add(txtActivationCode);

            Label lblInstName = new Label();
            lblInstName.Text = "Nome desta Máquina:";
            lblInstName.Font = new Font("Segoe UI", 8.5F, FontStyle.Regular);
            lblInstName.Location = new Point(12, 116);
            lblInstName.AutoSize = true;
            grpCloud.Controls.Add(lblInstName);

            txtInstallationName = new TextBox();
            txtInstallationName.Text = Environment.MachineName;
            txtInstallationName.Font = new Font("Segoe UI", 8.8F, FontStyle.Regular);
            txtInstallationName.Location = new Point(160, 113);
            txtInstallationName.Size = new Size(344, 24);
            grpCloud.Controls.Add(txtInstallationName);

            // Progress
            lblStatus = new Label();
            lblStatus.Text = "Pronto para instalar. Dados locais anteriores serão preservados.";
            lblStatus.ForeColor = Color.FromArgb(71, 85, 105);
            lblStatus.Font = new Font("Segoe UI", 8.5F, FontStyle.Regular);
            lblStatus.Location = new Point(24, 504);
            lblStatus.Size = new Size(520, 18);
            this.Controls.Add(lblStatus);

            progressBar = new ProgressBar();
            progressBar.Location = new Point(24, 526);
            progressBar.Size = new Size(520, 18);
            progressBar.Minimum = 0;
            progressBar.Maximum = 100;
            this.Controls.Add(progressBar);

            // Footer
            Panel footerLine = new Panel();
            footerLine.BackColor = Color.FromArgb(226, 232, 240);
            footerLine.Location = new Point(0, 560);
            footerLine.Size = new Size(580, 1);
            this.Controls.Add(footerLine);

            Label lblCopyright = new Label();
            lblCopyright.Text = "© 2026 NetPulse Client Agent · Sandro B. Siqueira";
            lblCopyright.ForeColor = Color.FromArgb(100, 116, 139);
            lblCopyright.Font = new Font("Segoe UI", 8F, FontStyle.Regular);
            lblCopyright.AutoSize = true;
            lblCopyright.Location = new Point(24, 578);
            this.Controls.Add(lblCopyright);

            btnCancel = new Button();
            btnCancel.Text = "Cancelar";
            btnCancel.Location = new Point(348, 572);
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
            btnInstall.Location = new Point(448, 572);
            btnInstall.Size = new Size(96, 30);
            btnInstall.Click += delegate { OnInstallClick(); };
            this.Controls.Add(btnInstall);

            this.FormClosing += delegate(object s, FormClosingEventArgs e)
            {
                if (isInstalling) e.Cancel = true;
            };
        }

        private void UpdateCloudFieldsState()
        {
            bool on = chkEnableCloud.Checked && !isInstalling;
            txtCloudUrl.Enabled = on;
            txtActivationCode.Enabled = on;
            txtInstallationName.Enabled = on;
        }

        private void BrowseFolder()
        {
            using (FolderBrowserDialog fbd = new FolderBrowserDialog())
            {
                fbd.Description = "Selecione a pasta onde o NetPulse Client Agent será instalado:";
                fbd.SelectedPath = txtInstallDir.Text;
                if (fbd.ShowDialog(this) == DialogResult.OK && !string.IsNullOrEmpty(fbd.SelectedPath))
                {
                    string selected = fbd.SelectedPath;
                    if (!selected.EndsWith(AppName, StringComparison.OrdinalIgnoreCase))
                    {
                        selected = Path.Combine(selected, AppName);
                    }
                    txtInstallDir.Text = selected;
                }
            }
        }

        private void OnInstallClick()
        {
            if (installCompleted)
            {
                string exePath = Path.Combine(txtInstallDir.Text.Trim(), "NetPulseAgent.exe");
                if (chkLaunchAfter.Checked && File.Exists(exePath))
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
            if (string.IsNullOrEmpty(targetDir))
            {
                MessageBox.Show("Informe uma pasta válida.", AppName, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }

            bool enableCloud = chkEnableCloud.Checked;
            string cloudUrlVal = txtCloudUrl.Text.Trim();
            string codeVal = txtActivationCode.Text.Trim();
            string instNameVal = txtInstallationName.Text.Trim();

            if (enableCloud && string.IsNullOrEmpty(cloudUrlVal) && string.IsNullOrEmpty(codeVal))
            {
                // Sem URL/código preenchidos: instala direto e permite configurar Servidor Local ou Cloud pelo dashboard
                enableCloud = false;
            }
            else if (enableCloud && (string.IsNullOrEmpty(cloudUrlVal) || string.IsNullOrEmpty(codeVal)))
            {
                DialogResult ans = MessageBox.Show(
                    "Informe tanto a URL do servidor quanto o Código de Ativação, ou clique em Sim para concluir a instalação e configurar depois pelo dashboard.",
                    AppName,
                    MessageBoxButtons.YesNo,
                    MessageBoxIcon.Question
                );
                if (ans != DialogResult.Yes) return;
                enableCloud = false;
            }

            bool createDesktop = chkDesktopShortcut.Checked;
            bool createStartMenu = chkStartMenuShortcut.Checked;
            bool enableStartup = chkStartWithWindows.Checked;
            bool configureFirewall = chkConfigureFirewall.Checked;
            bool openDashboardPort = chkOpenDashboardPort.Checked;

            SetUiBusy(true);

            Thread worker = new Thread(new ThreadStart(delegate
            {
                try
                {
                    UpdateProgress(5, "Encerrando instâncias anteriores do agente...");
                    StopRunningProcesses(targetDir);

                    if (!Directory.Exists(targetDir)) Directory.CreateDirectory(targetDir);

                    UpdateProgress(12, "Extraindo NetPulse Client Agent + LibreHardwareMonitor...");
                    long totalBytes = ExtractPayloadWithProgress(targetDir);

                    string exePath = Path.Combine(targetDir, "NetPulseAgent.exe");
                    string uninstallerPath = Path.Combine(targetDir, "UninstallNetPulseAgent.exe");
                    string iconPath = Path.Combine(targetDir, "icon.ico");

                    if (configureFirewall)
                    {
                        UpdateProgress(82, "Configurando regras de Firewall do Windows...");
                        ConfigureWindowsFirewall(exePath, targetDir, openDashboardPort);
                    }

                    UpdateProgress(88, "Criando atalhos e configurando inicialização com o Windows...");
                    if (createDesktop)
                    {
                        string desktopLnk = Path.Combine(
                            Environment.GetFolderPath(Environment.SpecialFolder.CommonDesktopDirectory),
                            AppName + ".lnk"
                        );
                        CreateShortcut(desktopLnk, exePath, targetDir, iconPath, "NetPulse Client Agent — Hardware e Monitoramento");
                    }

                    if (createStartMenu)
                    {
                        string startFolder = Path.Combine(
                            Environment.GetFolderPath(Environment.SpecialFolder.CommonPrograms),
                            AppName
                        );
                        if (!Directory.Exists(startFolder)) Directory.CreateDirectory(startFolder);
                        CreateShortcut(Path.Combine(startFolder, AppName + ".lnk"), exePath, targetDir, iconPath, "Abrir NetPulse Client Agent");
                        CreateShortcut(Path.Combine(startFolder, "Desinstalar " + AppName + ".lnk"), uninstallerPath, targetDir, iconPath, "Desinstalar NetPulse Client Agent");
                    }

                    if (enableCloud)
                    {
                        WriteCloudBootstrap(cloudUrlVal, codeVal, instNameVal);
                    }

                    UpdateProgress(94, "Registrando aplicativo, permissões de dados e Tarefa Agendada elevada...");
                    EnsureSharedDataPermissions();
                    RegisterInWindows(targetDir, exePath, uninstallerPath, iconPath, totalBytes, enableStartup);

                    UpdateProgress(100, "Instalação do NetPulse Client Agent concluída com sucesso!");

                    this.BeginInvoke(new Action(delegate
                    {
                        isInstalling = false;
                        installCompleted = true;
                        btnInstall.Enabled = true;
                        btnInstall.Text = "Concluir";
                        btnCancel.Enabled = false;
                        chkLaunchAfter.Enabled = true;
                    }));
                }
                catch (Exception ex)
                {
                    this.BeginInvoke(new Action(delegate
                    {
                        isInstalling = false;
                        SetUiBusy(false);
                        lblStatus.Text = "Erro durante a instalação.";
                        MessageBox.Show("Erro durante a instalação:\n\n" + ex.Message, AppName, MessageBoxButtons.OK, MessageBoxIcon.Error);
                    }));
                }
            }));
            worker.IsBackground = true;
            worker.Start();
        }

        private void SetUiBusy(bool busy)
        {
            isInstalling = busy;
            txtInstallDir.Enabled = !busy;
            btnBrowse.Enabled = !busy;
            chkDesktopShortcut.Enabled = !busy;
            chkStartMenuShortcut.Enabled = !busy;
            chkStartWithWindows.Enabled = !busy;
            chkConfigureFirewall.Enabled = !busy;
            chkOpenDashboardPort.Enabled = !busy;
            chkLaunchAfter.Enabled = !busy;
            chkEnableCloud.Enabled = !busy;
            UpdateCloudFieldsState();
            btnInstall.Enabled = !busy;
            btnCancel.Enabled = !busy;
        }

        private void UpdateProgress(int pct, string msg)
        {
            try
            {
                this.BeginInvoke(new Action(delegate
                {
                    progressBar.Value = Math.Max(0, Math.Min(100, pct));
                    lblStatus.Text = msg;
                }));
            }
            catch { }
        }

        private void RunHiddenCommand(string fileName, string arguments)
        {
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo(fileName, arguments)
                {
                    CreateNoWindow = true,
                    UseShellExecute = false,
                    WindowStyle = ProcessWindowStyle.Hidden
                };
                using (Process p = Process.Start(psi))
                {
                    if (p != null) p.WaitForExit(8000);
                }
            }
            catch { }
        }

        private void ConfigureWindowsFirewall(string agentExe, string installDir, bool openDashboardPort)
        {
            string nodeExe = Path.Combine(installDir, "server", "runtime", "node.exe");
            string probeExe = Path.Combine(installDir, "hardware", "NetPulseHardwareProbe.exe");

            // Limpa regras antigas antes de recriar (idempotente em atualizações)
            string[] oldRules = new string[]
            {
                "NetPulse Client Agent - HTTPS Cloud Outbound",
                "NetPulse Client Agent - Local Server LAN Outbound",
                "NetPulse Client Agent - SNMP LAN Outbound",
                "NetPulse Client Agent - ICMP Ping Outbound",
                "NetPulse Client Agent - Local Dashboard TCP 3000",
                "NetPulse Client Agent - Client Dashboard TCP 3010",
                "NetPulse Client Agent - Hardware Probe TCP 8085",
                "NetPulse Client Agent - App Outbound"
            };
            foreach (string r in oldRules)
            {
                RunHiddenCommand("netsh.exe", "advfirewall firewall delete rule name=\"" + r + "\"");
            }

            // 1. Saída HTTPS TCP 443 para sincronização com NetPulse Cloud (CGNAT safe)
            RunHiddenCommand("netsh.exe",
                "advfirewall firewall add rule name=\"NetPulse Client Agent - HTTPS Cloud Outbound\" dir=out action=allow protocol=TCP remoteport=443 program=\"" + nodeExe + "\" enable=yes");

            // 2. Saída TCP 3000 para envio a Servidor NetPulse Local na LAN
            RunHiddenCommand("netsh.exe",
                "advfirewall firewall add rule name=\"NetPulse Client Agent - Local Server LAN Outbound\" dir=out action=allow protocol=TCP remoteport=3000 program=\"" + nodeExe + "\" enable=yes");

            // 3. Saída SNMP UDP 161 para dispositivos de rede na LAN
            RunHiddenCommand("netsh.exe",
                "advfirewall firewall add rule name=\"NetPulse Client Agent - SNMP LAN Outbound\" dir=out action=allow protocol=UDP remoteport=161 program=\"" + nodeExe + "\" enable=yes");

            // 4. Saída ICMPv4 (ping)
            RunHiddenCommand("netsh.exe",
                "advfirewall firewall add rule name=\"NetPulse Client Agent - ICMP Ping Outbound\" dir=out action=allow protocol=icmpv4:8,any enable=yes");

            // 5. Permissão de saída para o executável principal do Agente
            RunHiddenCommand("netsh.exe",
                "advfirewall firewall add rule name=\"NetPulse Client Agent - App Outbound\" dir=out action=allow program=\"" + agentExe + "\" enable=yes");

            // 6. Porta local TCP 8085 para comunicação interna com LibreHardwareMonitor Probe
            if (File.Exists(probeExe))
            {
                RunHiddenCommand("netsh.exe",
                    "advfirewall firewall add rule name=\"NetPulse Client Agent - Hardware Probe TCP 8085\" dir=in action=allow protocol=TCP localport=8085 remoteip=127.0.0.1 program=\"" + probeExe + "\" enable=yes");
            }

            // 7. Entrada TCP 3010 na sub-rede local para abrir o Dashboard do Cliente (porta dedicada, sem conflito com Servidor 3000)
            if (openDashboardPort)
            {
                RunHiddenCommand("netsh.exe",
                    "advfirewall firewall add rule name=\"NetPulse Client Agent - Client Dashboard TCP 3010\" dir=in action=allow protocol=TCP localport=3010 remoteip=localsubnet program=\"" + nodeExe + "\" enable=yes");
            }
        }

        private static string EscapeJson(string input)
        {
            if (string.IsNullOrEmpty(input)) return "";
            return input.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", "").Replace("\n", "");
        }

        private void EnsureSharedDataPermissions()
        {
            try
            {
                string rootDir = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
                    "NetPulse Client Agent"
                );
                string dataDir = Path.Combine(rootDir, "data");
                if (!Directory.Exists(dataDir)) Directory.CreateDirectory(dataDir);
                // Concede permissão de modificação a BUILTIN\Users (SID independente de idioma)
                RunHiddenCommand("icacls.exe", "\"" + rootDir + "\" /grant *S-1-5-32-545:(OI)(CI)M /T /C");
            }
            catch { }
        }

        private void WriteCloudBootstrap(string cloudUrl, string code, string instName)
        {
            string dataDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
                "NetPulse Client Agent",
                "data"
            );
            if (!Directory.Exists(dataDir)) Directory.CreateDirectory(dataDir);
            string json = string.Format(
                "{{\"cloud_url\":\"{0}\",\"activation_code\":\"{1}\",\"installation_name\":\"{2}\"}}",
                EscapeJson(cloudUrl),
                EscapeJson(code),
                EscapeJson(instName)
            );
            File.WriteAllText(Path.Combine(dataDir, "cloud-bootstrap.json"), json, Encoding.UTF8);
        }

        private void StopRunningProcesses(string targetDir)
        {
            foreach (string procName in new string[] { "NetPulseAgent", "NetPulseHardwareProbe" })
            {
                foreach (Process p in Process.GetProcessesByName(procName))
                {
                    try { p.Kill(); p.WaitForExit(3000); } catch { }
                }
            }
            foreach (Process p in Process.GetProcessesByName("node"))
            {
                try
                {
                    string path = p.MainModule != null ? p.MainModule.FileName : "";
                    if (!string.IsNullOrEmpty(path) && path.StartsWith(targetDir, StringComparison.OrdinalIgnoreCase))
                    {
                        p.Kill();
                        p.WaitForExit(3000);
                    }
                }
                catch { }
            }
            Thread.Sleep(400);
        }

        private long ExtractPayloadWithProgress(string targetDir)
        {
            long totalBytes = 0;
            string fullTargetDir = Path.GetFullPath(targetDir);
            Stream zipStream = Assembly.GetExecutingAssembly().GetManifestResourceStream("NetPulseAgentPayload.zip");
            if (zipStream == null) throw new Exception("Payload embutido não encontrado no instalador.");

            using (zipStream)
            using (ZipArchive archive = new ZipArchive(zipStream, ZipArchiveMode.Read))
            {
                int total = archive.Entries.Count;
                int done = 0;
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
                        string parent = Path.GetDirectoryName(destPath);
                        if (!string.IsNullOrEmpty(parent) && !Directory.Exists(parent)) Directory.CreateDirectory(parent);
                        entry.ExtractToFile(destPath, true);
                        totalBytes += entry.Length;
                    }
                    done++;
                    if (total > 0 && (done % 6 == 0 || done == total))
                    {
                        UpdateProgress(12 + (int)((done * 68.0) / total), string.Format("Extraindo arquivos ({0}/{1})...", done, total));
                    }
                }
            }
            return totalBytes;
        }

        private void CreateShortcut(string shortcutPath, string targetPath, string workingDir, string iconPath, string desc)
        {
            try
            {
                Type shellType = Type.GetTypeFromProgID("WScript.Shell");
                if (shellType == null) return;
                object shell = Activator.CreateInstance(shellType);
                object sc = shellType.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { shortcutPath });
                Type t = sc.GetType();
                t.InvokeMember("TargetPath", BindingFlags.SetProperty, null, sc, new object[] { targetPath });
                t.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, sc, new object[] { workingDir });
                t.InvokeMember("Description", BindingFlags.SetProperty, null, sc, new object[] { desc });
                if (File.Exists(iconPath)) t.InvokeMember("IconLocation", BindingFlags.SetProperty, null, sc, new object[] { iconPath + ",0" });
                t.InvokeMember("Save", BindingFlags.InvokeMethod, null, sc, null);
            }
            catch { }
        }

        private void RegisterInWindows(string installDir, string exePath, string uninstallerPath, string iconPath, long totalBytes, bool enableStartup)
        {
            using (RegistryKey key = Registry.LocalMachine.CreateSubKey(UninstallRegPath))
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

            // Tarefa Agendada com privilégio elevado (RL HIGHEST) para iniciar com o Windows sem UAC
            // e garantir acesso total aos sensores do LibreHardwareMonitor
            RunHiddenCommand("schtasks.exe", "/Delete /TN \"" + TaskName + "\" /F");
            if (enableStartup)
            {
                RunHiddenCommand("schtasks.exe",
                    string.Format("/Create /TN \"{0}\" /TR \"\\\"{1}\\\" --minimized\" /SC ONLOGON /RL HIGHEST /F", TaskName, exePath));
            }
        }
    }
}
