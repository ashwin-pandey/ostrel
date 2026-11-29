import Foundation
import UIKit
import UniformTypeIdentifiers
import Capacitor

/// The share sheet and the document picker, for backups. Files are small JSON text (20 MB at most); the web layer
/// hands over base64 and gets base64 back, so no file path ever crosses the bridge.
@objc(BackupPlugin)
public class BackupPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "BackupPlugin"
    public let jsName = "Backup"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "shareFile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pickFile", returnType: CAPPluginReturnPromise),
    ]

    private var pickerDelegate: PickerDelegate?

    /// Writes the file to a temporary folder, shows the share sheet, and removes the file when the sheet closes.
    @objc func shareFile(_ call: CAPPluginCall) {
        guard let rawName = call.getString("name"), let encoded = call.getString("dataBase64"), let data = Data(base64Encoded: encoded) else {
            return call.reject("name and dataBase64 are required")
        }
        guard data.count <= SafeValues.maxFileBytes else { return call.reject("the file is too large to share") }
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("ostrel-share-\(UUID().uuidString)", isDirectory: true)
        let url = folder.appendingPathComponent(SafeValues.fileName(rawName))
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try data.write(to: url, options: .completeFileProtection)
        } catch {
            return call.reject("could not prepare the file: \(error.localizedDescription)")
        }
        DispatchQueue.main.async {
            guard let presenter = self.bridge?.viewController else {
                try? FileManager.default.removeItem(at: folder)
                return call.reject("nothing to present from")
            }
            let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
            sheet.popoverPresentationController?.sourceView = presenter.view
            sheet.popoverPresentationController?.sourceRect = CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.midY, width: 0, height: 0)
            sheet.popoverPresentationController?.permittedArrowDirections = []
            sheet.completionWithItemsHandler = { _, _, _, _ in
                try? FileManager.default.removeItem(at: folder)
                call.resolve()
            }
            presenter.present(sheet, animated: true)
        }
    }

    /// Lets the user choose a file; resolves `{ cancelled: true }` when they back out. The file is copied by the
    /// system into the app's temporary folder, read, and deleted.
    @objc func pickFile(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let presenter = self.bridge?.viewController else { return call.reject("nothing to present from") }
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.json, .plainText, .data], asCopy: true)
            picker.allowsMultipleSelection = false
            let delegate = PickerDelegate { urls in
                self.pickerDelegate = nil
                guard let url = urls?.first else { return call.resolve(["cancelled": true]) }
                defer { try? FileManager.default.removeItem(at: url) }
                let size = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
                guard size <= SafeValues.maxFileBytes else { return call.reject("the file is too large to be a backup") }
                guard let data = try? Data(contentsOf: url) else { return call.reject("could not read the file") }
                call.resolve(["name": SafeValues.fileName(url.lastPathComponent), "dataBase64": data.base64EncodedString()])
            }
            self.pickerDelegate = delegate
            picker.delegate = delegate
            presenter.present(picker, animated: true)
        }
    }
}

private final class PickerDelegate: NSObject, UIDocumentPickerDelegate {
    private let done: ([URL]?) -> Void
    init(_ done: @escaping ([URL]?) -> Void) { self.done = done }
    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) { done(urls) }
    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { done(nil) }
}
