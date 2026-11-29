# OpenJDKRuntime.framework: licences and source offer

The framework is the Java runtime of the app's on-device extension host. It contains the following third-party software.

## OpenJDK (the Zero VM, the class library and the native libraries)

Licence: GNU General Public License version 2 **with the Classpath Exception**. The full text is in
`legal/OPENJDK_GPLV2_CLASSPATH_EXCEPTION.txt` in the framework (and `licences/` in this folder); the additional licence
information and the assembly exception are next to it. Code that runs on this runtime (the server jar and the Android
extensions loaded into it) is not covered by the GPL because of the Classpath Exception.

The runtime is built from the `openjdk/mobile` repository at the commit pinned in `runtime.lock`, with the changes in
`patches/` (the iOS arm64 build, static linking of the Zero VM and the JNI libraries into one dynamic framework, and the
lookup of the static native entries in the whole process instead of the main executable). The build is scripted
(`build-runtime.sh`) and reproducible: the same inputs give the same manifest hash.

**Written offer of source.** The complete corresponding source of the runtime is the pinned upstream commit plus the
files in `patches/` and the scripts in this folder, all published in this repository. For three years from the date of
the release you received, anyone may ask for a copy of that source (on physical media, at cost) from the project's
maintainer at the contact address given on the project's page; no binary of the runtime is stored in the repository.

## libffi

MIT licence, `legal/LIBFFI_LICENSE.txt`. Built from the release tarball pinned in `runtime.lock` and linked statically.

## What is not included

No CUPS code (only its headers are used to let the build configure), no Metal tools (the build uses stand-ins for a
build-only JDK that is never shipped), no code from any third-party prebuilt runtime.
