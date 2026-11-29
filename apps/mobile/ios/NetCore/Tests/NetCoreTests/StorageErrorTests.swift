import XCTest
@testable import NetCore

final class StorageErrorTests: XCTestCase {
    func testPosixNoSpaceIsStorageFull() {
        XCTAssertTrue(StorageError.isOutOfSpace(POSIXError(.ENOSPC)))
        XCTAssertTrue(StorageError.isOutOfSpace(NSError(domain: NSPOSIXErrorDomain, code: Int(ENOSPC))))
    }

    func testCocoaWriteOutOfSpaceIsStorageFull() {
        XCTAssertTrue(StorageError.isOutOfSpace(NSError(domain: NSCocoaErrorDomain, code: NSFileWriteOutOfSpaceError)))
    }

    func testOtherErrorsAreNot() {
        XCTAssertFalse(StorageError.isOutOfSpace(POSIXError(.EACCES)))
        XCTAssertFalse(StorageError.isOutOfSpace(NSError(domain: NSCocoaErrorDomain, code: NSFileNoSuchFileError)))
        XCTAssertFalse(StorageError.isOutOfSpace(URLError(.timedOut)))
    }

    func testTheWebLayerGetsTheStorageFullCode() {
        XCTAssertEqual(NetErrorCode.storageFull.rawValue, "STORAGE_FULL")
    }

    func testAnOutOfSpaceWriteToASaveToFileFailsAsStorageFullNotAsASilentlyShortFile() throws {
        let result = TransportFailureMapper.failure(forWriteError: POSIXError(.ENOSPC))
        XCTAssertEqual(result.code, .storageFull)
        let other = TransportFailureMapper.failure(forWriteError: POSIXError(.EIO))
        XCTAssertEqual(other.code, .network)
    }
}
