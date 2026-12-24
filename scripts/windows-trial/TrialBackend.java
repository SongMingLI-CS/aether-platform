import org.springframework.boot.loader.launch.JarLauncher;

/** Keep the packaged application intact and run Spring's shutdown hooks on pipe EOF. */
public final class TrialBackend {
    public static void main(String[] args) throws Exception {
        Thread.ofPlatform().name("trial-parent").daemon().start(() -> {
            try {
                while (System.in.read() != -1) { /* parent still owns the pipe */ }
            } catch (java.io.IOException ignored) {
                // A broken pipe means the launcher is no longer available.
            }
            System.exit(0);
        });
        JarLauncher.main(args);
    }
}
