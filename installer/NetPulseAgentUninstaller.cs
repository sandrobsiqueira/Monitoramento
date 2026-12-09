using System;
using System.Diagnostics;
using System.IO;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

namespace NetPulseAgentUninstaller
{
    static class Program
    {
        private const string UninstallRegPath = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\NetPulseClientAgent";
        private const string StartupRegPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private const string StartupRegValue = "NetPulseClientAgent";
        private const string TaskName = "NetPulseClientAgent";

        [STAThread]
        static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            DialogResult confirm = MessageBox.Show(
                "Deseja desinstalar o NetPulse Client Agent deste computador?\n\n" +
                "O agente, o coletor LibreHardwareMonitor, os atalhos, a tarefa agendada e as regras de Firewall criadas serão removidos.",
                "Desinstalar NetPulse Client Agent",
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Question,
                MessageBoxDefaultButton.Button2
            );
            if (confirm != DialogResult.Yes) return;

            DialogResult removeData = MessageBox.Show(
                "Deseja também excluir os dados locais salvos (SQLite, fila de sincronização e credenciais do agente)?\n\n" +
                "Clique em 'Não' para preservar seus dados para futuras instalações.",
                "Dados Locais — NetPulse Client Agent",
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Warning,
                MessageBoxDefaultButton.Button2
            );

            string installDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\', '/');

            try
            {
                StopRunningProcesses(installDir);
                RemoveScheduledTaskAndFirewall();
                RemoveShortcuts();
                RemoveRegistryEntries();

                string sharedDataRoot = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
                    "NetPulse Client Agent"
                );
                string localDataRoot = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "NetPulse Client Agent"
                );

                if (removeData == DialogResult.Yes)
                {
                    TryDeleteDirectory(sharedDataRoot);
                    TryDeleteDirectory(localDataRoot);
                }
                else
                {
                    TryDeleteDirectory(Path.Combine(localDataRoot, "browser-profile"));
                }

                ScheduleSelfDelete(installDir);

                MessageBox.Show(
                    "O NetPulse Client Agent foi desinstalado com sucesso.\n\n" +
                    (removeData == DialogResult.Yes
                        ? "Todos os dados locais também foram removidos."
                        : "Seus dados locais foram preservados em:\n" + Path.Combine(sharedDataRoot, "data")),
                    "Desinstalação Concluída",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Information
                );
            }
            catch (Exception ex)
            {
                MessageBox.Show("Erro durante a desinstalação:\n\n" + ex.Message, "Erro", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }

        private static void RunHidden(string fileName, string args)
        {
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo(fileName, args)
                {
                    CreateNoWindow = true,
                    UseShellExecute = false,
                    WindowStyle = ProcessWindowStyle.Hidden
                };
                using (Process p = Process.Start(psi))
                {
                    if (p != null) p.WaitForExit(5000);
                }
            }
            catch { }
        }

        private static void StopRunningProcesses(string installDir)
        {
            foreach (string name in new string[] { "NetPulseAgent", "NetPulseHardwareProbe" })
            {
                foreach (Process p in Process.GetProcessesByName(name))
                {
                    try { p.Kill(); p.WaitForExit(3000); } catch { }
                }
            }
            foreach (Process p in Process.GetProcessesByName("node"))
            {
                try
                {
                    string path = p.MainModule != null ? p.MainModule.FileName : "";
                    if (!string.IsNullOrEmpty(path) && path.StartsWith(installDir, StringComparison.OrdinalIgnoreCase))
                    {
                        p.Kill();
                        p.WaitForExit(3000);
                    }
                }
                catch { }
            }
            Thread.Sleep(400);
        }

        private static void RemoveScheduledTaskAndFirewall()
        {
            RunHidden("schtasks.exe", "/Delete /TN \"" + TaskName + "\" /F");
            string[] rules = new string[]
            {
                "NetPulse Client Agent - HTTPS Cloud Outbound",
                "NetPulse Client Agent - Local Server LAN Outbound",
                "NetPulse Client Agent - SNMP LAN Outbound",
                "NetPulse Client Agent - ICMP Ping Outbound",
                "NetPulse Client Agent - Local Dashboard TCP 3000"
            };
            foreach (string r in rules)
            {
                RunHidden("netsh.exe", "advfirewall firewall delete rule name=\"" + r + "\"");
            }
        }

        private static void RemoveShortcuts()
        {
            try
            {
                string lnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonDesktopDirectory), "NetPulse Client Agent.lnk");
                if (File.Exists(lnk)) File.Delete(lnk);
            }
            catch { }
            try
            {
                string startFolder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonPrograms), "NetPulse Client Agent");
                TryDeleteDirectory(startFolder);
            }
            catch { }
        }

        private static void RemoveRegistryEntries()
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(StartupRegPath, true))
                {
                    if (key != null) key.DeleteValue(StartupRegValue, false);
                }
            }
            catch { }
            try { Registry.LocalMachine.DeleteSubKeyTree(UninstallRegPath, false); } catch { }
        }

        private static void TryDeleteDirectory(string path)
        {
            if (string.IsNullOrEmpty(path) || !Directory.Exists(path)) return;
            try { Directory.Delete(path, true); } catch { }
        }

        private static void ScheduleSelfDelete(string installDir)
        {
            if (string.IsNullOrEmpty(installDir) || installDir.Length < 8) return;
            Process.Start(new ProcessStartInfo("cmd.exe", "/c ping 127.0.0.1 -n 3 > nul & rd /s /q \"" + installDir + "\"")
            {
                WorkingDirectory = Path.GetTempPath(),
                CreateNoWindow = true,
                UseShellExecute = false,
                WindowStyle = ProcessWindowStyle.Hidden
            });
        }
    }
}
