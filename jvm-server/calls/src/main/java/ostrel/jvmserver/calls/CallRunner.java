package ostrel.jvmserver.calls;

import java.util.concurrent.Callable;
import java.util.concurrent.CancellationException;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.TimeoutException;

/**
 * Runs extension calls with a wall-clock timeout and cancel (J3.5). A JVM thread cannot be killed, so a call that
 * ignores interruption is abandoned: its slot is released, and at most {@code maxAbandoned} abandoned threads are
 * tolerated before new calls are rejected.
 */
public final class CallRunner implements AutoCloseable {
    public CallRunner(int maxConcurrent, int maxAbandoned) {
        throw new UnsupportedOperationException("not implemented");
    }

    /** Runs the task; throws TimeoutException after timeoutMs, CancellationException if cancelled by id,
     *  RejectedExecutionException when too many calls run or too many threads are abandoned. */
    public <T> T run(String callId, long timeoutMs, Callable<T> task) throws Exception {
        throw new UnsupportedOperationException("not implemented");
    }

    /** Cancels a running call by id. Returns false if no such call is running. */
    public boolean cancel(String callId) {
        throw new UnsupportedOperationException("not implemented");
    }

    public int abandonedCount() {
        throw new UnsupportedOperationException("not implemented");
    }

    @Override public void close() {}
}
