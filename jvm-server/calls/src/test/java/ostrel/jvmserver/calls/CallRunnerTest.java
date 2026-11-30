package ostrel.jvmserver.calls;

import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;

/** Dependency-free test runner: exits non-zero on any failure. */
public final class CallRunnerTest {
    private static int failures = 0;

    interface T { void run() throws Exception; }

    public static void main(String[] args) {
        test("the time a call spends paused is not counted against its budget", () -> {
            try (CallRunner r = new CallRunner(2, 2)) {
                eq("ok", r.run("a", 300, () -> {
                    r.pause("a");
                    Thread.sleep(800);
                    r.resume("a");
                    Thread.sleep(50);
                    return "ok";
                }));
            }
        });
        test("after a pause the rest of the budget still applies", () -> {
            try (CallRunner r = new CallRunner(2, 2)) {
                long t0 = System.nanoTime();
                try {
                    r.run("a", 300, () -> {
                        r.pause("a");
                        Thread.sleep(400);
                        r.resume("a");
                        Thread.sleep(5000);
                        return 1;
                    });
                    fail("no timeout");
                } catch (TimeoutException expected) {}
                long ms = (System.nanoTime() - t0) / 1_000_000;
                if (ms < 650 || ms > 1500) fail("timeout took " + ms + " ms, want about 700");
            }
        });
        test("pausing an unknown call is reported, not an error", () -> {
            try (CallRunner r = new CallRunner(2, 2)) {
                eq(false, r.pause("nope"));
                eq(false, r.resume("nope"));
            }
        });
        test("returns the result of a fast call", () -> {
            try (CallRunner r = new CallRunner(2, 2)) {
                eq("ok", r.run("a", 1000, () -> "ok"));
            }
        });
        test("propagates the task's own exception", () -> {
            try (CallRunner r = new CallRunner(2, 2)) {
                try { r.run("a", 1000, () -> { throw new IllegalStateException("boom"); }); fail("no throw"); }
                catch (IllegalStateException e) { eq("boom", e.getMessage()); }
            }
        });
        test("times out a slow call near the limit and interrupts it", () -> {
            AtomicBoolean interrupted = new AtomicBoolean();
            try (CallRunner r = new CallRunner(2, 2)) {
                long t0 = System.nanoTime();
                try {
                    r.run("a", 100, () -> { try { Thread.sleep(5000); } catch (InterruptedException e) { interrupted.set(true); } return 1; });
                    fail("no timeout");
                } catch (TimeoutException expected) {}
                long ms = (System.nanoTime() - t0) / 1_000_000;
                if (ms < 90 || ms > 1000) fail("timeout took " + ms + " ms");
                waitFor(interrupted, 1000);
                eq(0, r.abandonedCount());
            }
        });
        test("a call that ignores interruption is abandoned and does not block the next call", () -> {
            CountDownLatch release = new CountDownLatch(1);
            try (CallRunner r = new CallRunner(1, 2)) {
                try { r.run("stuck", 100, () -> { while (release.getCount() > 0) { try { release.await(); } catch (InterruptedException ignored) {} } return 0; }); fail("no timeout"); }
                catch (TimeoutException expected) {}
                eq(1, r.abandonedCount());
                eq("next", r.run("b", 1000, () -> "next"));
                release.countDown();
            }
        });
        test("rejects new calls once too many threads are abandoned, as overloaded and not busy", () -> {
            CountDownLatch release = new CountDownLatch(1);
            try (CallRunner r = new CallRunner(4, 1)) {
                try { r.run("s1", 50, () -> { while (release.getCount() > 0) { try { release.await(); } catch (InterruptedException ignored) {} } return 0; }); } catch (TimeoutException expected) {}
                try { r.run("b", 1000, () -> "x"); fail("expected rejection"); } catch (CallRunner.OverloadedException expected) {}
                release.countDown();
            }
        });
        test("cancel by id stops a running call", () -> {
            try (CallRunner r = new CallRunner(2, 2)) {
                ExecutorService ex = Executors.newSingleThreadExecutor();
                Future<String> f = ex.submit(() -> r.run("c1", 10_000, () -> { Thread.sleep(5000); return "late"; }));
                Thread.sleep(100);
                eq(true, r.cancel("c1"));
                try { f.get(1, TimeUnit.SECONDS); fail("no cancellation"); }
                catch (ExecutionException e) { if (!(e.getCause() instanceof CancellationException)) fail("got " + e.getCause()); }
                eq(false, r.cancel("c1"));
                ex.shutdownNow();
            }
        });
        test("rejects more concurrent calls than the limit", () -> {
            CountDownLatch hold = new CountDownLatch(1);
            try (CallRunner r = new CallRunner(1, 2)) {
                ExecutorService ex = Executors.newSingleThreadExecutor();
                ex.submit(() -> r.run("one", 5000, () -> { hold.await(); return 1; }));
                Thread.sleep(100);
                try { r.run("two", 1000, () -> 2); fail("expected rejection"); } catch (CallRunner.BusyException expected) {}
                hold.countDown();
                ex.shutdownNow();
            }
        });
        test("counts the calls that are running", () -> {
            CountDownLatch hold = new CountDownLatch(1);
            try (CallRunner r = new CallRunner(2, 1)) {
                eq(0, r.activeCount());
                ExecutorService ex = Executors.newSingleThreadExecutor();
                ex.submit(() -> r.run("one", 5000, () -> { hold.await(); return 1; }));
                long end = System.currentTimeMillis() + 2000;
                while (r.activeCount() == 0 && System.currentTimeMillis() < end) Thread.sleep(10);
                eq(1, r.activeCount());
                hold.countDown();
                end = System.currentTimeMillis() + 2000;
                while (r.activeCount() != 0 && System.currentTimeMillis() < end) Thread.sleep(10);
                eq(0, r.activeCount());
                ex.shutdownNow();
            }
        });
        if (failures > 0) { System.err.println(failures + " failed"); System.exit(1); }
        System.out.println("all passed");
    }

    private static void test(String name, T t) {
        try { t.run(); System.out.println("ok   " + name); }
        catch (Throwable e) { failures++; System.out.println("FAIL " + name + ": " + e); }
    }
    private static void waitFor(AtomicBoolean b, long ms) throws Exception {
        long end = System.currentTimeMillis() + ms;
        while (!b.get() && System.currentTimeMillis() < end) Thread.sleep(10);
        if (!b.get()) fail("condition not reached");
    }
    private static void eq(Object want, Object got) { if (!want.equals(got)) fail("want " + want + " got " + got); }
    private static void fail(String m) { throw new AssertionError(m); }
}
