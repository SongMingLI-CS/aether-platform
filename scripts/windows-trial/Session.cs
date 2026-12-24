using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;

namespace AetherTrial
{
    // The job owns only processes spawned for this session. If the launcher dies,
    // Windows closes its last handle and reaps the children, including Chromium.
    internal sealed class ChildJob : IDisposable
    {
        [StructLayout(LayoutKind.Sequential)]
        private struct Limits
        {
            public long PerProcess, PerJob;
            public uint Flags;
            public UIntPtr Minimum, Maximum;
            public uint Active;
            public UIntPtr Affinity;
            public uint Priority, Scheduling;
            public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
            public UIntPtr ProcessMemory, JobMemory, PeakProcess, PeakJob;
        }

        [DllImport("kernel32.dll")] private static extern IntPtr CreateJobObject(IntPtr attrs, string name);
        [DllImport("kernel32.dll")] private static extern bool SetInformationJobObject(IntPtr job, int type, ref Limits info, int size);
        [DllImport("kernel32.dll")] private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr handle);
        [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
        private IntPtr job;

        internal ChildJob()
        {
            job = CreateJobObject(IntPtr.Zero, null);
            var limits = new Limits { Flags = 0x2000 }; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            if (job == IntPtr.Zero || !SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(limits))) {
                Dispose();
                throw new InvalidOperationException("无法为本次体验创建独立进程组。");
            }
        }
        internal Process Start(ProcessStartInfo info)
        {
            Process child = Process.Start(info);
            if (!AssignProcessToJobObject(job, child.Handle) && !child.HasExited) {
                child.Kill();
                child.WaitForExit(5000);
                child.Dispose();
                throw new InvalidOperationException("无法隔离子进程。请关闭其他体验版后再试。");
            }
            return child;
        }
        public void Dispose()
        {
            if (job != IntPtr.Zero) CloseHandle(job);
            job = IntPtr.Zero;
        }
    }

    internal sealed class Session : IDisposable
    {
        private const string Database = "aether_trial";
        private const string Marker = "aether-trial-windows-v1";
        private const string Local = "127.0.0.1";
        private static readonly Encoding Utf8 = new UTF8Encoding(false);
        private readonly JavaScriptSerializer json = new JavaScriptSerializer();
        private readonly Action<string> report;
        private readonly string root, home, dbHome, java, storage, runtime, profile;
        private FileStream exclusive;
        private ChildJob job;
        private Process database, backend;
        private int dbPort;
        private volatile int webPort;
        private string stopPassword;
        private bool mysqlVerified;
        internal string Origin { get { return "http://" + Local + ":" + webPort; } }
        internal string Profile { get { return profile; } }
        internal string Client { get { return Path.Combine(root, "desktop", "Aether Platform.exe"); } }
        internal bool IsRunning {
            get { return backend != null && !backend.HasExited && database != null && !database.HasExited; }
        }
        internal bool Graceful { get; private set; }

        internal Session(Action<string> status)
        {
            report = status;
            root = AppDomain.CurrentDomain.BaseDirectory;
            runtime = Path.Combine(root, "server");
            string local = Environment.GetEnvironmentVariable("LOCALAPPDATA");
            if (String.IsNullOrEmpty(local) || !Regex.IsMatch(local, @"^[a-zA-Z]:[\\/]"))
                throw new InvalidOperationException("找不到本机应用数据目录。");
            home = Path.Combine(Path.GetFullPath(local), "Aether-Platform-Trial-v1");
            storage = Path.Combine(home, "storage");
            profile = Path.Combine(home, "profile");
            string program = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            dbHome = Path.Combine(program, "MySQL", "MySQL Server 8.0");
            var javaHome = Environment.GetEnvironmentVariable("JAVA_HOME");
            string[] jdks = { Path.Combine(root, "runtime"), javaHome, @"D:\JDK25",
                              Path.Combine(program, "Java", "jdk-21"), Path.Combine(program, "Java", "jdk-25") };
            foreach (var path in jdks) {
                if (String.IsNullOrEmpty(path) || !Regex.IsMatch(path, @"^[a-zA-Z]:[\\/]")) continue;
                string file = Path.Combine(path, "bin", "java.exe");
                if (File.Exists(file) && FileVersionInfo.GetVersionInfo(file).FileMajorPart >= 21) {
                    java = file;
                    break;
                }
            }
        }

        private static void Require(bool ok, string message)
        {
            if (!ok) throw new InvalidOperationException(message);
        }
        private static string Secret()
        {
            byte[] bytes = new byte[32];
            using (var random = RandomNumberGenerator.Create()) random.GetBytes(bytes);
            return BitConverter.ToString(bytes).Replace("-", "").ToLowerInvariant() + "aB1_";
        }
        private static void Plain(string path)
        {
            Require((File.GetAttributes(path) & FileAttributes.ReparsePoint) == 0,
                "体验目录包含链接，已停止。请保留原目录以便核对。");
        }
        private static void WriteNew(string file, string contents)
        {
            using (var stream = new FileStream(file, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            using (var writer = new StreamWriter(stream, Utf8)) writer.Write(contents);
        }
        private static int LocalPort()
        {
            var listener = new TcpListener(IPAddress.Loopback, 0);
            listener.ExclusiveAddressUse = true;
            try {
                listener.Start();
                return ((IPEndPoint)listener.LocalEndpoint).Port;
            } finally { listener.Stop(); }
        }

        private ProcessStartInfo Command(string file, params string[] args)
        {
            var info = new ProcessStartInfo(file) {
                WorkingDirectory = home, UseShellExecute = false, CreateNoWindow = true,
                Arguments = String.Join(" ", Array.ConvertAll(args, x => "\"" + x + "\""))
            };
            var env = info.EnvironmentVariables;
            env.Clear();
            foreach (string key in new [] { "SystemRoot", "SystemDrive", "ComSpec", "WINDIR", "ProgramFiles",
                                            "ProgramFiles(x86)", "ProgramData", "PATHEXT", "OS", "PROCESSOR_ARCHITECTURE" }) {
                string value = Environment.GetEnvironmentVariable(key);
                if (value != null) env[key] = value;
            }
            env["PATH"] = Path.GetDirectoryName(file) + ";" + Environment.SystemDirectory;
            env["TEMP"] = env["TMP"] = Path.Combine(home, "temp");
            env["USERPROFILE"] = env["HOME"] = env["APPDATA"] = env["LOCALAPPDATA"] = home;
            env["MYSQL_TEST_LOGIN_FILE"] = Path.Combine(home, "temp", "no-login-" + Guid.NewGuid().ToString("N"));
            return info;
        }

        private string Mysql(string file) { return Path.Combine(dbHome, "bin", file + ".exe"); }
        private string[] MysqlOptions(string directory, params string[] more)
        {
            var options = new List<string> {
                "--no-defaults", "--basedir=" + dbHome, "--datadir=" + directory,
                "--tmpdir=" + Path.Combine(home, "temp"), "--mysqlx=OFF", "--secure-file-priv=NULL",
                "--skip-log-bin", "--innodb-buffer-pool-size=64M", "--log-error-verbosity=2"
            };
            options.AddRange(more);
            return options.ToArray();
        }

        private static string Identity(string directory)
        {
            string auto = Path.Combine(directory, "db", "auto.cnf");
            Plain(auto);
            var match = Regex.Match(File.ReadAllText(auto), @"(?im)^server-uuid=([a-f0-9-]{36})\s*$");
            Guid id;
            Require(match.Success && Guid.TryParseExact(match.Groups[1].Value, "D", out id),
                "无法核对体验库标识，已停止。");
            return Marker + "\n" + match.Groups[1].Value;
        }

        private void Prepare()
        {
            Require(File.Exists(Client) && File.Exists(Path.Combine(runtime, "backend.jar")) &&
                    File.Exists(Path.Combine(runtime, "TrialBackend.class")),
                    "缺少程序文件。请完整解压体验包，保留 desktop 和 server 两个目录。");
            Require(java != null, "需要 Java 21 或更高版本。请设置 JAVA_HOME 后重新打开。");
            Require(File.Exists(Mysql("mysqld")) && File.Exists(Mysql("mysqladmin")),
                    "未找到 MySQL Server 8.0 标准安装目录。体验版只使用本机程序文件。");
            Directory.CreateDirectory(home);
            Plain(home);
            try {
                exclusive = new FileStream(Path.Combine(home, "session.lock"), FileMode.OpenOrCreate,
                                           FileAccess.ReadWrite, FileShare.None);
            } catch (IOException) {
                throw new InvalidOperationException("体验版正在运行。请从任务栏打开已启动的窗口。");
            }
            job = new ChildJob();
            foreach (string dir in new [] { Path.Combine(home, "temp"), profile }) {
                Directory.CreateDirectory(dir);
                Plain(dir);
            }
            if (!Directory.Exists(storage)) {
                Require(!Directory.Exists(Path.Combine(profile, "IndexedDB")),
                    "原体验库缺失，已保留本机待同步记录。请先从备份恢复完整目录。");
                report("首次启动，正在创建独立资料库");
                string stage = Path.Combine(home, "initial-" + Guid.NewGuid().ToString("N"));
                string data = Path.Combine(stage, "db");
                Directory.CreateDirectory(data);
                using (var init = job.Start(Command(Mysql("mysqld"), MysqlOptions(data,
                            "--initialize", "--log-error-verbosity=1", "--log-error=" + Path.Combine(stage, "init.log"))))) {
                    Require(init.WaitForExit(120000) && init.ExitCode == 0, "体验库初始化未完成。请检查磁盘空间和文件权限。");
                }
                WriteNew(Path.Combine(stage, "identity"), Identity(stage));
                Directory.Move(stage, storage);
            }
            Plain(storage);
            Plain(Path.Combine(storage, "db"));
            var marker = Path.Combine(storage, "identity");
            Plain(marker);
            Require(File.ReadAllText(marker) == Identity(storage), "资料库标识不匹配，已保留所有文件并停止启动。");
        }

        private void StartDatabase(string password)
        {
            report("正在打开本机资料库");
            string temp = Path.Combine(home, "temp");
            string nonce = Guid.NewGuid().ToString("N");
            string pid = Path.Combine(temp, nonce + ".pid");
            string log = Path.Combine(temp, nonce + ".log");
            string init = Path.Combine(temp, nonce + ".sql");
            stopPassword = Secret();
            dbPort = LocalPort();
            // The short-lived bootstrap is never used with a service or an existing installation.
            string sql =
                "CREATE DATABASE IF NOT EXISTS " + Database + " CHARACTER SET utf8mb4;\n" +
                "CREATE USER IF NOT EXISTS 'trial'@'127.0.0.1' IDENTIFIED BY '" + password + "';\n" +
                "ALTER USER 'trial'@'127.0.0.1' IDENTIFIED BY '" + password + "';\n" +
                "GRANT ALL ON " + Database + ".* TO 'trial'@'127.0.0.1';\n" +
                "CREATE USER IF NOT EXISTS 'stopper'@'127.0.0.1' IDENTIFIED BY '" + stopPassword + "';\n" +
                "ALTER USER 'stopper'@'127.0.0.1' IDENTIFIED BY '" + stopPassword + "';\n" +
                "GRANT SHUTDOWN ON *.* TO 'stopper'@'127.0.0.1';\n";
            WriteNew(init, sql);
            try {
                database = job.Start(Command(Mysql("mysqld"), MysqlOptions(Path.Combine(storage, "db"),
                    "--no-monitor", "--bind-address=" + Local, "--skip-name-resolve", "--port=" + dbPort,
                    "--init-file=" + init, "--log-error=" + log, "--pid-file=" + pid)));
                var watch = Stopwatch.StartNew();
                while (watch.Elapsed.TotalSeconds < 90 && !database.HasExited) {
                    if (File.Exists(pid) && File.Exists(log)) {
                        string contents;
                        using (var s = new FileStream(log, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
                        using (var r = new StreamReader(s)) contents = r.ReadToEnd();
                        if (contents.Contains("ready for connections") &&
                            File.ReadAllText(pid).Trim() == database.Id.ToString(CultureInfo.InvariantCulture)) {
                            mysqlVerified = true;
                            return;
                        }
                    }
                    Thread.Sleep(160);
                }
                throw new InvalidOperationException("体验库未正常启动。请确认程序目录可用，稍后重新打开。");
            } finally {
                File.Delete(init);
            }
        }

        private void StartBackend(string password)
        {
            report("正在检查资料版本和本地索引");
            var info = Command(java, "-Xms64m", "-Xmx512m", "-XX:TieredStopAtLevel=1",
                "-XX:ActiveProcessorCount=4", "-Dfile.encoding=UTF-8", "-Duser.home=" + home,
                "-Djava.io.tmpdir=" + Path.Combine(home, "temp"), "-cp",
                runtime + ";" + Path.Combine(runtime, "backend.jar"), "TrialBackend");
            var env = info.EnvironmentVariables;
            env["SPRING_CONFIG_LOCATION"] = "classpath:/application.properties";
            env["DB_URL"] = "jdbc:mysql://" + Local + ":" + dbPort + "/" + Database +
                           "?allowPublicKeyRetrieval=true&sslMode=DISABLED&serverTimezone=UTC";
            env["DB_USERNAME"] = "trial";
            env["DB_PASSWORD"] = password;
            env["SERVER_ADDRESS"] = Local;
            env["SERVER_PORT"] = "0";
            env["SPRING_LIFECYCLE_TIMEOUT_PER_SHUTDOWN_PHASE"] = "15s";
            env["AETHER_EMBEDDING_PROVIDER"] = "fingerprint";
            env["AETHER_VECTORSTORE_PROVIDER"] = "memory";
            info.RedirectStandardInput = info.RedirectStandardOutput = info.RedirectStandardError = true;
            backend = job.Start(info);
            backend.OutputDataReceived += delegate(object sender, DataReceivedEventArgs args) {
                if (args.Data == null || webPort != 0) return;
                Match m = Regex.Match(args.Data, @"Tomcat started on port (\d+) ");
                if (m.Success) webPort = Int32.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture);
            };
            backend.BeginOutputReadLine();
            backend.BeginErrorReadLine();
            var watch = Stopwatch.StartNew();
            while (IsRunning && watch.Elapsed.TotalSeconds < 100) {
                if (webPort > 0) {
                    try {
                        if ((string)Request("/actuator/health")["status"] == "UP") return;
                    } catch (WebException) { }
                }
                Thread.Sleep(200);
            }
            throw new InvalidOperationException("本机后端未就绪。请检查 JDK 版本和可用内存，再重新打开。");
        }

        private Dictionary<string, object> Request(string path, object body = null, string library = null, string key = null)
        {
            Require(IsRunning && webPort > 0, "本地服务已断开。");
            var req = (HttpWebRequest)WebRequest.Create(Origin + path);
            req.Proxy = null;
            req.AllowAutoRedirect = false;
            req.Timeout = req.ReadWriteTimeout = 15000;
            if (body != null) {
                req.Method = "POST";
                req.Headers["X-Library-Id"] = library;
                req.Headers["X-Library-Epoch"] = "1";
                if (key != null) req.Headers["Idempotency-Key"] = key;
                byte[] data = Utf8.GetBytes(json.Serialize(body));
                req.ContentType = "application/json";
                req.ContentLength = data.Length;
                using (var output = req.GetRequestStream()) output.Write(data, 0, data.Length);
            }
            using (var response = req.GetResponse())
            using (var reader = new StreamReader(response.GetResponseStream(), Utf8))
                return json.Deserialize<Dictionary<string, object>>(reader.ReadToEnd());
        }

        private void Seed()
        {
            string ready = Path.Combine(storage, "prepared");
            var scope = (Dictionary<string, object>)Request("/api/v1/capabilities")["data"];
            string library = (string)scope["libraryId"];
            if (File.Exists(ready)) {
                Plain(ready);
                Require(File.ReadAllText(ready) == library, "当前资料库与体验版记录不一致，已停止。");
                return;
            }
            Require((string)scope["epoch"] == "1", "体验库已恢复过，跳过示例并停止。请核对资料库。");
            report("正在准备五条示例笔记和关系图");
            string[] notes = {
                "漫步地图 · 城市观察计划\n选一条熟悉的小路，记录光线、树影和声音。把观察写成短笔记，再连成自己的地图。",
                "光影手记 · 傍晚\n日落前半小时，西侧墙面会映出完整的树冠。下次带上同一张取景卡，在原地比较阴天与晴天的差异。",
                "声音地图 · 桥下\n桥洞把脚步声拉长了。沿河往东走二十步，回声变轻，水声变得清晰。",
                "植物观察 · 银杏\n校门口两株银杏相隔十步。靠路灯的那株落叶较晚，明年秋天可以每周拍一次照片。",
                "下一次散步\n在这里写下自己的发现。试试搜索「桥下」，再打开「知识图谱」查看笔记之间的关系。"
            };
            var ids = new List<long>();
            for (int i = 0; i < notes.Length; i++) {
                string key = "b3bcf6b5-9291-49e3-bf24-26c2276610f" + i;
                var response = Request("/api/v1/atoms", new { contentType = "TEXT", contentText = notes[i] }, library, key);
                ids.Add(Convert.ToInt64(((Dictionary<string, object>)response["data"])["id"]));
            }
            foreach (var pair in new [] { new [] {0,1}, new [] {0,2}, new [] {0,3}, new [] {1,3}, new [] {2,4} }) {
                var link = new { sourceAtomId = ids[pair[0]], targetAtomId = ids[pair[1]] };
                Request("/api/v1/connections", link, library);
            }
            WriteNew(ready, library);
        }

        internal void Open()
        {
            Prepare();
            string password = Secret();
            StartDatabase(password);
            StartBackend(password);
            Seed();
        }
        internal ProcessStartInfo DesktopInfo()
        {
            var info = Command(Client, "--user-data-dir=" + profile, "--disable-background-networking",
                "--disable-component-update", "--disable-sync", "--no-first-run", "--lang=zh-CN");
            info.EnvironmentVariables["AETHER_BACKEND_URL"] = Origin;
            info.EnvironmentVariables["AETHER_EXIT_ON_CLOSE"] = "1";
            return info;
        }
        internal void RunDesktop()
        {
            report("正在打开 Aether Platform");
            using (var client = job.Start(DesktopInfo())) {
                while (!client.WaitForExit(500)) {
                    if (!IsRunning) {
                        report("服务已停止，请关闭体验版后重新打开。");
                        client.WaitForExit();
                        break;
                    }
                    else if (client.MainWindowHandle != IntPtr.Zero) {
                        report("已打开");
                        client.WaitForExit();
                        break;
                    }
                    client.Refresh();
                }
                Require(client.ExitCode == 0, "桌面端已中断。笔记与待同步记录已保留，请重新打开。");
            }
        }

        public void Dispose()
        {
            try {
                if (backend != null && !backend.HasExited) {
                    backend.StandardInput.Close();
                    if (!backend.WaitForExit(45000)) { backend.Kill(); backend.WaitForExit(5000); }
                }
            } finally {
                try {
                    if (mysqlVerified && database != null && !database.HasExited) {
                        var shutdown = Command(Mysql("mysqladmin"), "--no-defaults", "--protocol=tcp", "--host=" + Local,
                                               "--port=" + dbPort, "--user=stopper", "--connect-timeout=5", "shutdown");
                        shutdown.EnvironmentVariables["MYSQL_PWD"] = stopPassword;
                        using (var stop = job.Start(shutdown)) {
                            Graceful = stop.WaitForExit(20000) && stop.ExitCode == 0 &&
                                       database.WaitForExit(15000) && database.ExitCode == 0 &&
                                       (backend == null || (backend.HasExited && backend.ExitCode == 0));
                        }
                    }
                } finally {
                    stopPassword = null;
                    if (job != null) job.Dispose();
                    if (database != null) database.Dispose();
                    if (backend != null) backend.Dispose();
                    if (exclusive != null) exclusive.Dispose();
                }
            }
        }
    }
}
