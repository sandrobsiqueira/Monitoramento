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
        private const string AppName = "System Monitor (NetPulse Agent)";
        private const string FolderName = "NetPulse Local Agent";
        private const string UninstallRegPath = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\NetPulseLocalAgent";
        private const string StartupRegPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private const string StartupRegValue = "NetPulseLocalAgent";

        [STAThread]
        static void Main()
        {
            Application.EnableVisualStyles();
            DialogResult confirm = MessageBox.Show(
                "Deseja remover o " + AppName + " deste computador?\n\nAs configurações salvas em %LocalAppData%\\" + FolderName + " serão preservadas.",
                "Desinstalar " + AppName,
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Question
            );
            if (confirm != DialogResult.Yes) return;

            string installDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');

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
                        exePath.StartsWith(installDir, StringComparison.OrdinalIgnoreCase))
                    {
                        p.Kill();
                        p.WaitForExit(3000);
                    }
                }
                catch { }
            }
            try
            {
                string lhmScript = Path.Combine(installDir, "setup-lhm-task.ps1");
                if (File.Exists(lhmScript))
                {
                    ProcessStartInfo psi = new ProcessStartInfo("powershell.exe", "-NoProfile -ExecutionPolicy Bypass -File \"" + lhmScript + "\" -Uninstall -Silent");
                    psi.UseShellExecute = true;
                    psi.Verb = "runas";
                    psi.WindowStyle = ProcessWindowStyle.Hidden;
                    Process pr = Process.Start(psi);
                    if (pr != null) pr.WaitForExit(10000);
                }
            }
            catch { }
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
            Thread.Sleep(300);

            try
            {
                string desktopLnk = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
                    "System Monitor (NetPulse).lnk"
                );
                if (File.Exists(desktopLnk)) File.Delete(desktopLnk);

                string startFolder = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.Programs),
                    FolderName
                );
                if (Directory.Exists(startFolder)) Directory.Delete(startFolder, true);

                using (RegistryKey runKey = Registry.CurrentUser.OpenSubKey(StartupRegPath, true))
                {
                    if (runKey != null) runKey.DeleteValue(StartupRegValue, false);
                }
                Registry.CurrentUser.DeleteSubKeyTree(UninstallRegPath, false);
            }
            catch { }

            try
            {
                Process.Start(new ProcessStartInfo("cmd.exe", "/C ping 127.0.0.1 -n 3 > nul & rmdir /S /Q \"" + installDir + "\"")
                {
                    CreateNoWindow = true,
                    UseShellExecute = false,
                    WindowStyle = ProcessWindowStyle.Hidden
                });
            }
            catch { }

            MessageBox.Show(
                AppName + " foi desinstalado com sucesso.",
                "Desinstalação Concluída",
                MessageBoxButtons.OK,
                MessageBoxIcon.Information
            );
        }
    }
}
