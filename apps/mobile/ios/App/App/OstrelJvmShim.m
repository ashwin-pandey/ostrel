// JNI shim for the on-device JVM (ITT-99, J2.1). Reference: the throwaway spike harness (ITT-97, jvm_thread).
// Compiles to a stub when the JNI headers are not on the include path (build setting OSTREL_JVM_JNI_INCLUDE), so the
// app builds everywhere; with the headers it loads the runtime framework by path and creates the VM.
#import "OstrelJvmShim.h"
#include <dlfcn.h>
#include <stdio.h>
#include <string.h>

#if __has_include("jni.h")
#define OSTREL_JVM_REAL 1
#include "jni.h"

typedef void (*LoadFunctionsFn)(void);
typedef jint (*CreateVMFn)(JavaVM **, void **, void *);

static JavaVM *gVM = NULL;

static void set_err(char *err, int errLen, const char *msg) {
    if (err && errLen > 0) snprintf(err, (size_t)errLen, "%s", msg);
}

int OstrelJvmCreate(const char *frameworkBinary, const char *const *options, int count, char *err, int errLen) {
    if (gVM) { set_err(err, errLen, "VM already created in this process"); return -1; }
    void *h = dlopen(frameworkBinary, RTLD_NOW | RTLD_GLOBAL);
    if (!h) { set_err(err, errLen, dlerror()); return -2; }
    LoadFunctionsFn load = (LoadFunctionsFn)dlsym(h, "MangatanOpenJDKLoadFunctions");
    CreateVMFn create = (CreateVMFn)dlsym(h, "JNI_CreateJavaVM");
    if (!create) { set_err(err, errLen, "JNI_CreateJavaVM not found in the runtime"); return -3; }
    if (load) load();
    JavaVMOption *o = calloc((size_t)count, sizeof(JavaVMOption));
    for (int i = 0; i < count; i++) o[i].optionString = strdup(options[i]);
    JavaVMInitArgs a = {.version = JNI_VERSION_1_8, .nOptions = count, .options = o, .ignoreUnrecognized = JNI_TRUE};
    JNIEnv *env = NULL;
    jint r = create(&gVM, (void **)&env, &a);
    if (r != JNI_OK) { gVM = NULL; set_err(err, errLen, "JNI_CreateJavaVM failed"); return -4; }
    return 0;
}

int OstrelJvmBridgeStart(int port, const char *dataDir, const char *token, char *err, int errLen) {
    if (!gVM) { set_err(err, errLen, "VM not created"); return -1; }
    JNIEnv *env = NULL;
    BOOL attached = NO;
    if ((*gVM)->GetEnv(gVM, (void **)&env, JNI_VERSION_1_8) == JNI_EDETACHED) {
        if ((*gVM)->AttachCurrentThread(gVM, (void **)&env, NULL) != JNI_OK) { set_err(err, errLen, "attach failed"); return -2; }
        attached = YES;
    }
    int result = -3;
    jclass c = (*env)->FindClass(env, "mextensionserver/EmbeddedBridge");
    jmethodID m = c ? (*env)->GetStaticMethodID(env, c, "start", "(ILjava/lang/String;Ljava/lang/String;)I") : NULL;
    if (!m) {
        set_err(err, errLen, "EmbeddedBridge.start(int,String,String) not found: the jar needs the 3-argument start");
        if ((*env)->ExceptionCheck(env)) (*env)->ExceptionClear(env);
    } else {
        jstring jd = (*env)->NewStringUTF(env, dataDir);
        jstring jt = (*env)->NewStringUTF(env, token);
        result = (int)(*env)->CallStaticIntMethod(env, c, m, port, jd, jt);
        if ((*env)->ExceptionCheck(env)) {
            (*env)->ExceptionClear(env);
            set_err(err, errLen, "EmbeddedBridge.start threw");
            result = -4;
        }
    }
    if (attached) (*gVM)->DetachCurrentThread(gVM);
    return result;
}

BOOL OstrelJvmShimIsReal(void) { return YES; }

#else
#define OSTREL_JVM_REAL 0

int OstrelJvmCreate(const char *frameworkBinary, const char *const *options, int count, char *err, int errLen) {
    if (err && errLen > 0) snprintf(err, (size_t)errLen, "built without the JVM runtime (OSTREL_JVM_JNI_INCLUDE not set)");
    return -100;
}
int OstrelJvmBridgeStart(int port, const char *dataDir, const char *token, char *err, int errLen) {
    if (err && errLen > 0) snprintf(err, (size_t)errLen, "built without the JVM runtime");
    return -100;
}
BOOL OstrelJvmShimIsReal(void) { return NO; }
#endif
