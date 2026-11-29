// JNI shim for the on-device JVM (ITT-99, J2.1). Plain C functions so Swift can call them through the bridging header.
// The JVM runtime itself is loaded with dlopen at run time, so the app builds and runs without it (JVM sources are then
// reported as unavailable). Return convention: 0 or a positive value is success; a negative value is an error and the
// message is written to `err`.
#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

/// Loads the runtime framework and creates the one JVM of this process. `frameworkBinary` is the path of the runtime
/// framework's executable. Must be called on a thread with a large stack (the caller sets 16 MB).
int OstrelJvmCreate(const char *frameworkBinary, const char *_Nonnull const *_Nonnull options, int count, char *err, int errLen);

/// Calls `EmbeddedBridge.start(int port, String dataDir, String token)` on the server jar. Returns the bound port.
/// The token is passed as a JNI argument only; it never goes on a command line or in the environment.
int OstrelJvmBridgeStart(int port, const char *dataDir, const char *token, char *err, int errLen);

/// True when the JNI headers were available at build time, so the shim is the real one and not a stub.
BOOL OstrelJvmShimIsReal(void);

NS_ASSUME_NONNULL_END
