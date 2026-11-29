import Foundation

/// Recognises "the disk is full" however the system reports it (POSIX ENOSPC, or Cocoa's write-out-of-space error).
enum StorageError {
    static func isOutOfSpace(_ error: Error) -> Bool {
        if let posix = error as? POSIXError, posix.code == .ENOSPC { return true }
        let ns = error as NSError
        if ns.domain == NSPOSIXErrorDomain && ns.code == Int(ENOSPC) { return true }
        if ns.domain == NSCocoaErrorDomain && ns.code == NSFileWriteOutOfSpaceError { return true }
        if let underlying = ns.userInfo[NSUnderlyingErrorKey] as? Error, underlying as NSError != ns { return isOutOfSpace(underlying) }
        return false
    }
}

/// What a failed write to the `saveTo` file becomes for the web layer.
enum TransportFailureMapper {
    static func failure(forWriteError error: Error) -> NetError {
        if StorageError.isOutOfSpace(error) { return NetError(.storageFull, "the device storage is full") }
        return NetError(.network, "the response could not be written to disk")
    }
}
