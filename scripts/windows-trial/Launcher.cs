using System;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;

[assembly: AssemblyTitle("Aether Platform")]
[assembly: AssemblyDescription("Aether Platform 本机体验版")]
[assembly: AssemblyVersion("0.1.0.0")]

namespace AetherTrial
{
    internal sealed class Launcher : Form
    {
        [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
        private readonly Label status;
        private readonly Label hint;
        private readonly ProgressBar progress;
        private bool finished;
        private volatile bool closing;

        [STAThread]
        private static void Main()
        {
            SetProcessDPIAware();
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            using (var window = new Launcher()) Application.Run(window);
        }

        private Launcher()
        {
            AutoScaleDimensions = new SizeF(96F, 96F);
            AutoScaleMode = AutoScaleMode.Dpi;
            StartPosition = FormStartPosition.CenterScreen;
            Text = "Aether Platform";
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            FormBorderStyle = FormBorderStyle.FixedSingle;
            MaximizeBox = false;
            ClientSize = new Size(448, 196);
            BackColor = Color.FromArgb(249, 250, 254);
            Controls.Add(new PictureBox { Image = Icon.ToBitmap(), SizeMode = PictureBoxSizeMode.Zoom,
                Bounds = new Rectangle(26, 30, 36, 36) });
            Controls.Add(new Label { Text = "Aether Platform", Font = new Font("Segoe UI", 16, FontStyle.Bold),
                AutoSize = true, Location = new Point(72, 28), ForeColor = Color.FromArgb(28, 37, 52) });
            Controls.Add(new Label { Text = "本机体验版", Font = new Font("Microsoft YaHei UI", 10),
                AutoSize = true, Location = new Point(335, 38), ForeColor = Color.FromArgb(80, 77, 189) });
            status = new Label { Text = "正在检查运行环境", Font = new Font("Microsoft YaHei UI", 10.5f),
                Bounds = new Rectangle(26, 86, 398, 27), ForeColor = Color.FromArgb(38, 49, 68) };
            progress = new ProgressBar { Bounds = new Rectangle(28, 121, 392, 6), Style = ProgressBarStyle.Marquee,
                                         MarqueeAnimationSpeed = 22 };
            hint = new Label { Text = "笔记保存在本机，下次打开可继续使用。", Font = new Font("Microsoft YaHei UI", 9),
                Bounds = new Rectangle(26, 144, 402, 42), ForeColor = Color.FromArgb(80, 94, 112) };
            Controls.AddRange(new Control[] { status, progress, hint });
            Shown += async delegate { await Launch(); };
            FormClosing += delegate(object sender, FormClosingEventArgs e) {
                if (finished || e.CloseReason != CloseReason.UserClosing) return;
                e.Cancel = true;
                closing = true;
                hint.Text = "正在安全退出，请稍候。";
                if (Visible) WindowState = FormWindowState.Normal;
            };
        }

        private void UpdateStatus(string message)
        {
            BeginInvoke((Action)delegate {
                if (message == "已打开") Hide();
                else {
                    status.Text = message;
                    if (!Visible && message.StartsWith("服务已停止")) Show();
                }
            });
        }

        private async Task Launch()
        {
            string error = null;
            try {
                await Task.Run(delegate {
                    var session = new Session(UpdateStatus);
                    using (session) {
                        session.Open();
                        if (!closing) session.RunDesktop();
                    }
                    if (!session.Graceful) throw new InvalidOperationException("未能确认服务正常关闭。请保留数据目录，下次启动后核对笔记。");
                });
            } catch (InvalidOperationException e) {
                error = e.Message;
            } catch (UnauthorizedAccessException) {
                error = "没有写入独立资料目录的权限。请使用本机普通账户，并检查应用数据目录。";
            } catch (Exception e) {
                error = "未能打开本机体验版。请完整解压，检查 Java、MySQL 和磁盘空间。已保留原有资料。\n\n" +
                        "当前步骤　" + status.Text + "\n错误类型　" + e.GetType().Name;
            }
            finished = true;
            if (error != null) {
                Environment.ExitCode = 1;
                Hide();
                MessageBox.Show(error, Text, MessageBoxButtons.OK, MessageBoxIcon.Information);
            }
            Close();
        }
    }
}
