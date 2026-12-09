using System;
using System.Diagnostics;
using System.IO;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

namespace NetPulseUninstaller
{
    static class Program
    {
        private const string UninstallRegPath = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\NetPulseLocal";
        private const string StartupRegPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private const string StartupRegValue = "NetPulseLocal";

        [STAThread]
        static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            DialogResult confirm = MessageBox.Show(
                "Deseja desinstalar o NetPulse Local deste computador?\n\n" +
                "O aplicativo, os atalhos e as entradas no menu Iniciar serão removidos.",
                "Desinstalar NetPulse Local",
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Question,
                MessageBoxDefaultButton.Button2
            );

            if (confirm != DialogResult.Yes)
            {
                return;
            }

            DialogResult removeData = MessageBox.Show(
                "Deseja também excluir os dados locais salvos?\n\n" +
                "Isso apagará o banco de dados SQLite (ativos cadastrados, grupos, logs de auditoria e configurações SMTP).\n\n" +
                "Clique em 'Não' para manter seus dados preservados para futuras instalações.",
                "Dados Locais — NetPulse Local",
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Warning,
                MessageBoxDefaultButton.Button2
            );

            string installDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\', '/');

            try
            {
                StopRunningProcesses(installDir);
                RemoveShortcuts();
                RemoveRegistryEntries();

                string localDataRoot = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "NetPulse Local"
                );

                if (removeData == DialogResult.Yes)
                {
                    TryDeleteDirectory(localDataRoot);
                }
                else
                {
                    TryDeleteDirectory(Path.Combine(localDataRoot, "browser-profile"));
                }

                ScheduleSelfDelete(installDir);

                MessageBox.Show(
                    "O NetPulse Local foi desinstalado com sucesso.\n\n" +
                    (removeData == DialogResult.Yes
                        ? "Todos os dados locais também foram removidos."
                        : "Seus dados locais foram preservados em:\n" + Path.Combine(localDataRoot, "data")),
                    "Desinstalação Concluída",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Information
                );
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    "Ocorreu um erro durante a desinstalação:\n\n" + ex.Message,
                    "Erro na Desinstalação",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
            }
        }

        private static void StopRunningProcesses(string installDir)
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
                        exePath.StartsWith(installDir, StringComparison.OrdinalIgnoreCase))
                    {
                        p.Kill();
                        p.WaitForExit(3000);
                    }
                }
                catch { }
            }

            Thread.Sleep(400);
        }

        private static void RemoveShortcuts()
        {
            try
            {
                string desktopShortcut = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
                    "NetPulse Local.lnk"
                );
                if (File.Exists(desktopShortcut)) File.Delete(desktopShortcut);
            }
            catch { }

            try
            {
                string startMenuFolder = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.Programs),
                    "NetPulse Local"
                );
                TryDeleteDirectory(startMenuFolder);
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

            try
            {
                Registry.CurrentUser.DeleteSubKeyTree(UninstallRegPath, false);
            }
            catch { }
        }

        private static void TryDeleteDirectory(string path)
        {
            if (string.IsNullOrEmpty(path) || !Directory.Exists(path)) return;
            try
            {
                Directory.Delete(path, true);
            }
            catch { }
        }

        private static void ScheduleSelfDelete(string installDir)
        {
            if (string.IsNullOrEmpty(installDir) || installDir.Length < 8) return;

            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = "cmd.exe";
            psi.Arguments = "/c ping 127.0.0.1 -n 3 > nul & rd /s /q \"" + installDir + "\"";
            psi.WorkingDirectory = Path.GetTempPath();
            psi.CreateNoWindow = true;
            psi.UseShellExecute = false;
            psi.WindowStyle = ProcessWindowStyle.Hidden;
            Process.Start(psi);
        }
    }
}
