using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

namespace NetPulseSetup
{
    static class Program
    {
        [STAThread]
        static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new SetupForm());
        }
    }

    class SetupForm : Form
    {
        private const string AppName = "NetPulse Local";
        private const string Publisher = "Sandro B. Siqueira";
        private const string UninstallRegPath = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\NetPulseLocal";
        private const string StartupRegPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private const string StartupRegValue = "NetPulseLocal";

        private readonly string appVersion;
        private TextBox txtInstallDir;
        private Button btnBrowse;
        private CheckBox chkDesktopShortcut;
        private CheckBox chkStartMenuShortcut;
        private CheckBox chkStartWithWindows;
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

        public SetupForm()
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
                if (ver != null)
                {
                    return string.Format("{0}.{1}.{2}", ver.Major, ver.Minor, ver.Build);
                }
            }
            catch { }
            return "2.0.1";
        }

        private void InitializeUi()
        {
            this.Text = string.Format("Instalador — {0} v{1}", AppName, appVersion);
            this.Size = new Size(560, 610);
            this.FormBorderStyle = FormBorderStyle.FixedDialog;
            this.MaximizeBox = false;
            this.MinimizeBox = true;
            this.StartPosition = FormStartPosition.CenterScreen;
            this.BackColor = Color.FromArgb(248, 250, 252);
            this.Font = new Font("Segoe UI", 9.5F, FontStyle.Regular);

            try
            {
                this.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            }
            catch { }

            // Header Banner
            Panel header = new Panel();
            header.Dock = DockStyle.Top;
            header.Height = 92;
            header.BackColor = Color.FromArgb(15, 23, 42);
            this.Controls.Add(header);

            Panel accentBar = new Panel();
            accentBar.Dock = DockStyle.Bottom;
            accentBar.Height = 3;
            accentBar.BackColor = Color.FromArgb(6, 182, 212);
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
            lblTitle.Font = new Font("Segoe UI", 14F, FontStyle.Bold);
            lblTitle.AutoSize = true;
            lblTitle.Location = new Point(84, 18);
            header.Controls.Add(lblTitle);

            Label lblSub = new Label();
            lblSub.Text = "Monitoramento de Ativos de Rede, Descoberta ARP, Inventário e Auditoria";
            lblSub.ForeColor = Color.FromArgb(148, 163, 184);
            lblSub.Font = new Font("Segoe UI", 8.8F, FontStyle.Regular);
            lblSub.AutoSize = true;
            lblSub.Location = new Point(86, 48);
            header.Controls.Add(lblSub);

            // Intro text
            Label lblIntro = new Label();
            lblIntro.Text = "Este assistente instalará o NetPulse Local de forma completa e independente (não requer Node.js nem banco de dados externo).";
            lblIntro.ForeColor = Color.FromArgb(51, 65, 85);
            lblIntro.Location = new Point(24, 108);
            lblIntro.Size = new Size(500, 36);
            this.Controls.Add(lblIntro);

            // Install Dir
            Label lblDir = new Label();
            lblDir.Text = "Pasta de instalação:";
            lblDir.Font = new Font("Segoe UI", 9F, FontStyle.Bold);
            lblDir.ForeColor = Color.FromArgb(30, 41, 59);
            lblDir.AutoSize = true;
            lblDir.Location = new Point(24, 152);
            this.Controls.Add(lblDir);

            string defaultDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Programs",
                AppName
            );

            txtInstallDir = new TextBox();
            txtInstallDir.Text = defaultDir;
            txtInstallDir.Location = new Point(24, 174);
            txtInstallDir.Size = new Size(396, 26);
            this.Controls.Add(txtInstallDir);

            btnBrowse = new Button();
            btnBrowse.Text = "Procurar...";
            btnBrowse.Location = new Point(428, 173);
            btnBrowse.Size = new Size(96, 27);
            btnBrowse.Click += delegate { BrowseFolder(); };
            this.Controls.Add(btnBrowse);

            // Options
            chkDesktopShortcut = new CheckBox();
            chkDesktopShortcut.Text = "Criar atalho na Área de Trabalho";
            chkDesktopShortcut.Checked = true;
            chkDesktopShortcut.AutoSize = true;
            chkDesktopShortcut.Location = new Point(26, 214);
            this.Controls.Add(chkDesktopShortcut);

            chkStartMenuShortcut = new CheckBox();
            chkStartMenuShortcut.Text = "Criar atalho no Menu Iniciar";
            chkStartMenuShortcut.Checked = true;
            chkStartMenuShortcut.AutoSize = true;
            chkStartMenuShortcut.Location = new Point(26, 240);
            this.Controls.Add(chkStartMenuShortcut);

            chkStartWithWindows = new CheckBox();
            chkStartWithWindows.Text = "Iniciar agente e monitoramento automaticamente em segundo plano com o Windows";
            chkStartWithWindows.Checked = true;
            chkStartWithWindows.AutoSize = true;
            chkStartWithWindows.Location = new Point(26, 266);
            this.Controls.Add(chkStartWithWindows);

            chkLaunchAfter = new CheckBox();
            chkLaunchAfter.Text = "Abrir NetPulse ao concluir a instalação";
            chkLaunchAfter.Checked = true;
            chkLaunchAfter.AutoSize = true;
            chkLaunchAfter.Location = new Point(26, 292);
            this.Controls.Add(chkLaunchAfter);

            // Seção Opcional NetPulse Cloud (Modo B)
            GroupBox grpCloud = new GroupBox();
            grpCloud.Text = "NetPulse Cloud — Sincronização Remota (Opcional)";
            grpCloud.Font = new Font("Segoe UI", 8.8F, FontStyle.Bold);
            grpCloud.ForeColor = Color.FromArgb(15, 23, 42);
            grpCloud.Location = new Point(24, 322);
            grpCloud.Size = new Size(500, 148);
            this.Controls.Add(grpCloud);

            chkEnableCloud = new CheckBox();
            chkEnableCloud.Text = "Ativar sincronização com servidor NetPulse Cloud (HTTPS / CGNAT)";
            chkEnableCloud.Font = new Font("Segoe UI", 8.8F, FontStyle.Regular);
            chkEnableCloud.Checked = false;
            chkEnableCloud.AutoSize = true;
            chkEnableCloud.Location = new Point(12, 22);
            chkEnableCloud.CheckedChanged += delegate { UpdateCloudFieldsState(); };
            grpCloud.Controls.Add(chkEnableCloud);

            Label lblCloudUrl = new Label();
            lblCloudUrl.Text = "URL HTTPS do Servidor:";
            lblCloudUrl.Font = new Font("Segoe UI", 8.5F, FontStyle.Regular);
            lblCloudUrl.Location = new Point(12, 50);
            lblCloudUrl.AutoSize = true;
            grpCloud.Controls.Add(lblCloudUrl);

            txtCloudUrl = new TextBox();
            txtCloudUrl.Text = "";
            txtCloudUrl.Font = new Font("Segoe UI", 8.8F, FontStyle.Regular);
            txtCloudUrl.Location = new Point(155, 47);
            txtCloudUrl.Size = new Size(330, 24);
            txtCloudUrl.Enabled = false;
            grpCloud.Controls.Add(txtCloudUrl);

            Label lblCode = new Label();
            lblCode.Text = "Código de Ativação:";
            lblCode.Font = new Font("Segoe UI", 8.5F, FontStyle.Regular);
            lblCode.Location = new Point(12, 82);
            lblCode.AutoSize = true;
            grpCloud.Controls.Add(lblCode);

            txtActivationCode = new TextBox();
            txtActivationCode.Text = "";
            txtActivationCode.Font = new Font("Consolas", 9F, FontStyle.Regular);
            txtActivationCode.CharacterCasing = CharacterCasing.Upper;
            txtActivationCode.Location = new Point(155, 79);
            txtActivationCode.Size = new Size(330, 24);
            txtActivationCode.Enabled = false;
            grpCloud.Controls.Add(txtActivationCode);

            Label lblInstName = new Label();
            lblInstName.Text = "Nome da Instalação:";
            lblInstName.Font = new Font("Segoe UI", 8.5F, FontStyle.Regular);
            lblInstName.Location = new Point(12, 114);
            lblInstName.AutoSize = true;
            grpCloud.Controls.Add(lblInstName);

            txtInstallationName = new TextBox();
            txtInstallationName.Text = Environment.MachineName;
            txtInstallationName.Font = new Font("Segoe UI", 8.8F, FontStyle.Regular);
            txtInstallationName.Location = new Point(155, 111);
            txtInstallationName.Size = new Size(330, 24);
            txtInstallationName.Enabled = false;
            grpCloud.Controls.Add(txtInstallationName);

            // Progress
            lblStatus = new Label();
            lblStatus.Text = "Pronto para instalar. Seus dados locais existentes serão preservados.";
            lblStatus.ForeColor = Color.FromArgb(71, 85, 105);
            lblStatus.Font = new Font("Segoe UI", 8.5F, FontStyle.Regular);
            lblStatus.Location = new Point(24, 478);
            lblStatus.Size = new Size(500, 18);
            this.Controls.Add(lblStatus);

            progressBar = new ProgressBar();
            progressBar.Location = new Point(24, 500);
            progressBar.Size = new Size(500, 18);
            progressBar.Minimum = 0;
            progressBar.Maximum = 100;
            progressBar.Value = 0;
            this.Controls.Add(progressBar);

            // Footer
            Panel footerLine = new Panel();
            footerLine.BackColor = Color.FromArgb(226, 232, 240);
            footerLine.Location = new Point(0, 528);
            footerLine.Size = new Size(560, 1);
            this.Controls.Add(footerLine);

            Label lblCopyright = new Label();
            lblCopyright.Text = "© 2026 Desenvolvido por Sandro B. Siqueira";
            lblCopyright.ForeColor = Color.FromArgb(100, 116, 139);
            lblCopyright.Font = new Font("Segoe UI", 8F, FontStyle.Regular);
            lblCopyright.AutoSize = true;
            lblCopyright.Location = new Point(24, 544);
            this.Controls.Add(lblCopyright);

            btnCancel = new Button();
            btnCancel.Text = "Cancelar";
            btnCancel.Location = new Point(328, 536);
            btnCancel.Size = new Size(92, 30);
            btnCancel.Click += delegate
            {
                if (!isInstalling) this.Close();
            };
            this.Controls.Add(btnCancel);

            btnInstall = new Button();
            btnInstall.Text = "Instalar";
            btnInstall.BackColor = Color.FromArgb(8, 145, 178);
            btnInstall.ForeColor = Color.White;
            btnInstall.FlatStyle = FlatStyle.Flat;
            btnInstall.FlatAppearance.BorderSize = 0;
            btnInstall.Font = new Font("Segoe UI", 9.5F, FontStyle.Bold);
            btnInstall.Location = new Point(428, 536);
            btnInstall.Size = new Size(96, 30);
            btnInstall.Click += delegate { OnInstallClick(); };
            this.Controls.Add(btnInstall);

            this.FormClosing += delegate(object sender, FormClosingEventArgs e)
            {
                if (isInstalling)
                {
                    e.Cancel = true;
                }
            };
        }

        private void UpdateCloudFieldsState()
        {
            bool on = chkEnableCloud.Checked && !isInstalling;
            txtCloudUrl.Enabled = on;
            txtActivationCode.Enabled = on;
            txtInstallationName.Enabled = on;
        }

        private static string EscapeJson(string input)
        {
            if (string.IsNullOrEmpty(input)) return "";
            return input.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", "").Replace("\n", "");
        }

        private void WriteCloudBootstrapIfConfigured(bool enableCloud, string cloudUrl, string activationCode, string installationName)
        {
            if (!enableCloud) return;
            if (string.IsNullOrEmpty(cloudUrl) || string.IsNullOrEmpty(activationCode)) return;

            string dataDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "NetPulse Local",
                "data"
            );
            if (!Directory.Exists(dataDir)) Directory.CreateDirectory(dataDir);

            string bootstrapPath = Path.Combine(dataDir, "cloud-bootstrap.json");
            string json = string.Format(
                "{{\"cloud_url\":\"{0}\",\"activation_code\":\"{1}\",\"installation_name\":\"{2}\"}}",
                EscapeJson(cloudUrl),
                EscapeJson(activationCode),
                EscapeJson(installationName)
            );
            File.WriteAllText(bootstrapPath, json, System.Text.Encoding.UTF8);
        }

        private void BrowseFolder()
        {
            using (FolderBrowserDialog fbd = new FolderBrowserDialog())
            {
                fbd.Description = "Selecione a pasta onde o NetPulse Local será instalado:";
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
                string exePath = Path.Combine(txtInstallDir.Text.Trim(), "NetPulseLocal.exe");
                if (chkLaunchAfter.Checked && File.Exists(exePath))
                {
                    try
                    {
                        Process.Start(new ProcessStartInfo(exePath)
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
                MessageBox.Show("Informe uma pasta válida para a instalação.", AppName, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }

            Stream embeddedStream = Assembly.GetExecutingAssembly().GetManifestResourceStream("NetPulsePayload.zip");
            string externalZip = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "payload.zip");
            if (embeddedStream == null && !File.Exists(externalZip))
            {
                MessageBox.Show(
                    "Os dados do aplicativo não foram encontrados dentro deste instalador.",
                    "Erro no Instalador",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                return;
            }
            if (embeddedStream != null) embeddedStream.Dispose();

            bool createDesktop = chkDesktopShortcut.Checked;
            bool createStartMenu = chkStartMenuShortcut.Checked;
            bool enableStartup = chkStartWithWindows.Checked;
            bool enableCloud = chkEnableCloud.Checked;
            string cloudUrlVal = txtCloudUrl.Text.Trim();
            string activationCodeVal = txtActivationCode.Text.Trim();
            string instNameVal = txtInstallationName.Text.Trim();

            if (enableCloud && (string.IsNullOrEmpty(cloudUrlVal) || string.IsNullOrEmpty(activationCodeVal)))
            {
                MessageBox.Show(
                    "Para ativar a sincronização Cloud na instalação, informe a URL HTTPS do servidor e o Código de Ativação (ou desmarque a opção para instalar em Modo Local).",
                    AppName,
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Warning
                );
                return;
            }

            SetUiBusy(true);

            Thread worker = new Thread(new ThreadStart(delegate
            {
                try
                {
                    UpdateProgress(5, "Verificando instâncias em execução...");
                    StopRunningProcesses(targetDir);

                    if (!Directory.Exists(targetDir))
                    {
                        Directory.CreateDirectory(targetDir);
                    }

                    UpdateProgress(10, "Extraindo arquivos do NetPulse Local...");
                    long totalBytes = ExtractPayloadWithProgress(targetDir);

                    string exePath = Path.Combine(targetDir, "NetPulseLocal.exe");
                    string uninstallerPath = Path.Combine(targetDir, "UninstallNetPulse.exe");
                    string iconPath = Path.Combine(targetDir, "icon.ico");

                    UpdateProgress(88, "Criando atalhos no Windows...");
                    if (createDesktop)
                    {
                        string desktopLnk = Path.Combine(
                            Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
                            AppName + ".lnk"
                        );
                        CreateShortcut(desktopLnk, exePath, targetDir, iconPath, "NetPulse Local — Monitoramento de Ativos de Rede");
                    }

                    if (createStartMenu)
                    {
                        string startFolder = Path.Combine(
                            Environment.GetFolderPath(Environment.SpecialFolder.Programs),
                            AppName
                        );
                        if (!Directory.Exists(startFolder)) Directory.CreateDirectory(startFolder);

                        CreateShortcut(
                            Path.Combine(startFolder, AppName + ".lnk"),
                            exePath,
                            targetDir,
                            iconPath,
                            "Abrir NetPulse Local"
                        );
                        CreateShortcut(
                            Path.Combine(startFolder, "Desinstalar " + AppName + ".lnk"),
                            uninstallerPath,
                            targetDir,
                            iconPath,
                            "Desinstalar NetPulse Local"
                        );
                    }

                    UpdateProgress(95, "Registrando aplicativo no Windows...");
                    WriteCloudBootstrapIfConfigured(enableCloud, cloudUrlVal, activationCodeVal, instNameVal);
                    RegisterInWindows(targetDir, uninstallerPath, iconPath, totalBytes, enableStartup);

                    UpdateProgress(100, "Instalação concluída com sucesso!");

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
                        MessageBox.Show(
                            "Não foi possível concluir a instalação:\n\n" + ex.Message,
                            "Erro na Instalação",
                            MessageBoxButtons.OK,
                            MessageBoxIcon.Error
                        );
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
            chkLaunchAfter.Enabled = !busy;
            chkEnableCloud.Enabled = !busy;
            UpdateCloudFieldsState();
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
            foreach (Process p in Process.GetProcessesByName("NetPulseLocal"))
            {
                try
                {
                    p.Kill();
                    p.WaitForExit(3000);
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

            Thread.Sleep(350);
        }

        private long ExtractPayloadWithProgress(string targetDir)
        {
            long totalExtractedBytes = 0;
            string fullTargetDir = Path.GetFullPath(targetDir);

            Stream zipStream = Assembly.GetExecutingAssembly().GetManifestResourceStream("NetPulsePayload.zip");
            if (zipStream == null)
            {
                string externalZip = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "payload.zip");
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

                    if (!destPath.StartsWith(fullTargetDir, StringComparison.OrdinalIgnoreCase))
                    {
                        continue;
                    }

                    if (string.IsNullOrEmpty(entry.Name) || entryPath.EndsWith("\\"))
                    {
                        if (!Directory.Exists(destPath)) Directory.CreateDirectory(destPath);
                    }
                    else
                    {
                        string parentDir = Path.GetDirectoryName(destPath);
                        if (!string.IsNullOrEmpty(parentDir) && !Directory.Exists(parentDir))
                        {
                            Directory.CreateDirectory(parentDir);
                        }
                        entry.ExtractToFile(destPath, true);
                        totalExtractedBytes += entry.Length;
                    }

                    processed++;
                    if (totalEntries > 0 && (processed % 5 == 0 || processed == totalEntries))
                    {
                        int pct = 10 + (int)((processed * 75.0) / totalEntries);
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
            object shortcut = shellType.InvokeMember(
                "CreateShortcut",
                BindingFlags.InvokeMethod,
                null,
                shell,
                new object[] { shortcutPath }
            );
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

        private void RegisterInWindows(string installDir, string uninstallerPath, string iconPath, long totalBytes, bool enableStartup)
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
                        string exePath = Path.Combine(installDir, "NetPulseLocal.exe");
                        runKey.SetValue(StartupRegValue, "\"" + exePath + "\" --headless");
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
