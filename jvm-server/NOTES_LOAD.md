# Slow loads: findings, J3.10 proposal, suspension (ITT-100)

## What the slow load was

Loading an APK the first time converts it (dex2jar, then `BytecodeEditor.fixAndroidClasses`). It is pure computation, not a
wait: on a Mac with `java -Xint` (interpreter only, like the phone's VM) one large package keeps a thread at 100 % CPU for
more than 90 seconds, a small one for about 10. The phone is slower still. Three thread dumps, taken 10 s apart, were all in
ASM's `Analyzer`/`Frame.merge`, reached from `ClassHierarchy.<init>` (`findArgumentTypeRedirects`),
`collectLazyValueTypes` and `repairDexAllocations`: one whole-program dataflow pass each, over every method of every class
in the converted jar. A second load running at the same time does answer (tested with one CPU), so what starves other work
on a small CPU budget is the busy thread that nobody stops; the conversion now checks the interrupt flag at each method
analysis, so a timed-out load really stops.

## What changed (J3.8)

- `apk.load` has its own budget: `timeoutMs` 1 to 600000, default 30000. The host passes 300000 for a first load.
- The timeout message names the step (reading, checking, converting, starting the package).
- `load.progress` frames every 5 s (step, elapsed ms); `-Dostrel.progressIntervalMs` shortens it for tests.
- A cut-short conversion keeps nothing in the converted-jar cache; one that finishes after its call gave up is kept, so the
  next load is instant (tests for both).
- Patch `0002-cancellable-conversion.patch` (two small changes to upstream files); everything else is overlay.

## J3.10 proposal (not started): make the conversion cheaper

Estimate before work: what the three passes cost per class is not measured separately yet; the dumps suggest they are about
equal, so the first step (half a day) is to time each pass and each class on a real package with `-Xint`. Then, in order of
expected gain:

1. **Skip classes that cannot need the repair.** `repairDexAllocations` only matters for methods with the `new`/`invokespecial`
   pattern dex2jar erases; a cheap scan of the class's instructions (no dataflow) can rule most classes and methods out.
   Likely the biggest win (most methods have no allocations of the affected kind). 1 to 2 days with the equivalence test
   (`BytecodeEditorEquivalenceTest`) as the guard: output must be byte-identical for every package we have.
2. **One analysis per method instead of three.** The passes analyse the same method separately; share the frames when the
   method is not changed between passes. 1 to 2 days, riskier (frames go stale after a rewrite).
3. **Analyse only classes the extension reaches** (skip bundled library classes the source never loads). Highest gain,
   highest risk; only if 1 and 2 are not enough.

Target: a first load of the largest package under 60 s on the phone. Cannot be promised before step 0 is measured on the
device.

## When the app is suspended

iOS freezes the whole process, JVM included, usually within seconds of leaving the foreground. A load that is running then
simply stops making progress: nothing is lost, and when the app comes back the thread continues where it was. Two clocks
matter:

- **The jar's budget** uses `nanoTime`. On Darwin that clock stops while the device sleeps but keeps running while the
  device is awake and the app is only suspended, so a load can find its 300 s budget used up on resume and end with
  `timeout` although it computed for only a few seconds. A `timeout` right after resume therefore does not prove the load
  was slow.
- **The host's deadline** (125 s) has the same problem if it is a wall-clock timer.

Recommendation (host side, reader-49): pause the load deadline when the app resigns active and restart it with the time
that was left when it becomes active again; on becoming active again, ping the jar, and if a load was running and has
ended with `timeout` within a few seconds of the resume, retry it once (a retry is cheap: the next attempt re-converts only
what the first one did not keep, and nothing partial is kept). The jar could do the pause itself if the host sent
`host.pause` and `host.resume` frames; that is a small addition and I will build it if the lead wants it.
