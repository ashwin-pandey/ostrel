package ostrel.jvmserver.calls;

import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.CancellationException;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Runs extension calls with a wall-clock timeout and cancel (J3.5). A JVM thread cannot be killed, so a call that
 * ignores interruption is abandoned: its slot is released, and at most {@code maxAbandoned} abandoned threads are
 * tolerated before new calls are rejected.
 */
public final class CallRunner implements AutoCloseable {
    /** How long an interrupted call gets to exit before it counts as abandoned. */
    private static final long GRACE_MS = 100;

    /** The concurrency limit is reached: retry later. */
    public static final class BusyException extends RejectedExecutionException {
        public BusyException(String message) { super(message); }
    }

    /** Too many timed-out threads are still running: the process should be restarted on demand. */
    public static final class OverloadedException extends RejectedExecutionException {
        public OverloadedException(String message) { super(message); }
    }

    private static final class Call {
        final CompletableFuture<Object> result = new CompletableFuture<>();
        final AtomicBoolean abandoned = new AtomicBoolean();
        volatile Thread thread;
        /** While paused (waiting for something that is not the extension's own time) the budget does not run. */
        private long pausedNanos = 0;
        private long pauseStart = 0;

        synchronized void pause() { if (pauseStart == 0) pauseStart = System.nanoTime(); }
        synchronized void resume() { if (pauseStart != 0) { pausedNanos += System.nanoTime() - pauseStart; pauseStart = 0; } }
        synchronized long pausedTotal() { return pausedNanos + (pauseStart != 0 ? System.nanoTime() - pauseStart : 0); }
    }

    private final int maxConcurrent;
    private final int maxAbandoned;
    private final Object lock = new Object();
    private final Map<String, Call> calls = new HashMap<>();
    private int active = 0;
    private int abandonedThreads = 0;
    private boolean closed = false;

    public CallRunner(int maxConcurrent, int maxAbandoned) {
        if (maxConcurrent < 1 || maxAbandoned < 0) throw new IllegalArgumentException("bad limits");
        this.maxConcurrent = maxConcurrent;
        this.maxAbandoned = maxAbandoned;
    }

    /** Runs the task; throws TimeoutException after timeoutMs, CancellationException if cancelled by id,
     *  BusyException when too many calls run, OverloadedException when too many threads are abandoned. */
    @SuppressWarnings("unchecked")
    public <T> T run(String callId, long timeoutMs, Callable<T> task) throws Exception {
        Call call = new Call();
        synchronized (lock) {
            if (closed) throw new RejectedExecutionException("runner closed");
            if (calls.containsKey(callId)) throw new IllegalArgumentException("duplicate call id");
            if (abandonedThreads >= maxAbandoned) throw new OverloadedException("too many abandoned calls");
            if (active >= maxConcurrent) throw new BusyException("too many concurrent calls");
            active++;
            calls.put(callId, call);
        }
        Thread t = new Thread(() -> {
            try {
                call.result.complete(task.call());
            } catch (Throwable e) {
                call.result.completeExceptionally(e);
            } finally {
                synchronized (lock) {
                    if (call.abandoned.get()) abandonedThreads--;
                }
            }
        }, "call-" + callId);
        t.setDaemon(true);
        call.thread = t;
        try {
            t.start();
            return (T) await(call, timeoutMs);
        } catch (TimeoutException e) {
            stop(call);
            throw e;
        } catch (CancellationException e) {
            stop(call);
            throw e;
        } catch (ExecutionException e) {
            Throwable c = e.getCause();
            if (c instanceof Exception) throw (Exception) c;
            if (c instanceof Error) throw (Error) c;
            throw e;
        } finally {
            synchronized (lock) {
                calls.remove(callId);
                active--;
            }
        }
    }

    /** Waits for the call's result; the time the call spends paused is not part of its budget. */
    private static Object await(Call call, long timeoutMs) throws Exception {
        long start = System.nanoTime();
        while (true) {
            long remaining = timeoutMs * 1_000_000L + call.pausedTotal() - (System.nanoTime() - start);
            if (remaining <= 0) throw new TimeoutException();
            try {
                return call.result.get(Math.min(remaining / 1_000_000L + 1, 50), TimeUnit.MILLISECONDS);
            } catch (TimeoutException slice) {
                // not yet: look at the budget again
            }
        }
    }

    /** Stops the clock of a running call (it is waiting for the host, not computing). False if no such call is running. */
    public boolean pause(String callId) {
        Call call;
        synchronized (lock) { call = calls.get(callId); }
        if (call == null) return false;
        call.pause();
        return true;
    }

    /** Starts the clock again. False if no such call is running. */
    public boolean resume(String callId) {
        Call call;
        synchronized (lock) { call = calls.get(callId); }
        if (call == null) return false;
        call.resume();
        return true;
    }

    /** Cancels a running call by id. Returns false if no such call is running. */
    public boolean cancel(String callId) {
        Call call;
        synchronized (lock) {
            call = calls.get(callId);
        }
        if (call == null) return false;
        return call.result.completeExceptionally(new CancellationException("cancelled"));
    }

    /** Calls currently running (abandoned threads are not counted). */
    public int activeCount() {
        synchronized (lock) {
            return active;
        }
    }

    public int abandonedCount() {
        synchronized (lock) {
            return abandonedThreads;
        }
    }

    /** Interrupts the call's thread; if it does not exit within the grace period it is counted as abandoned. */
    private void stop(Call call) throws InterruptedException {
        Thread t = call.thread;
        if (t == null) return;
        t.interrupt();
        t.join(GRACE_MS);
        if (t.isAlive()) {
            synchronized (lock) {
                call.abandoned.set(true);
                // The thread may have exited between isAlive and here; settle the count either way.
                if (t.isAlive()) abandonedThreads++;
                else call.abandoned.set(false);
            }
        }
    }

    @Override public void close() {
        synchronized (lock) {
            closed = true;
            for (Call c : calls.values()) c.result.completeExceptionally(new CancellationException("closed"));
        }
    }
}
