import Foundation

/// A visit may start with a copy from the last visit to this server.
/// Only a fresh snapshot protects it from that visit's delayed sign-out.
@MainActor public final class OfflineVisit {
    public enum Erasure { case current, previous, forget }
    private static let visits = NSHashTable<OfflineVisit>.weakObjects()
    private static var next = 0
    private let order: Int
    private let server: UUID
    private var superseded = false
    private var revoked = false
    private var left = false
    // Leaving can still flush a removal already received for this server.
    public var canFlushCopy: Bool { !revoked && !superseded }
    public var canUseCopy: Bool { canFlushCopy && !left }
    public var discardCopy: (@MainActor () -> Void)?

    public init(server: UUID) {
        Self.next += 1
        order = Self.next
        self.server = server
        Self.visits.add(self)
    }

    /// A notification can switch servers before the old screen disappears.
    public static func leave(_ server: UUID) {
        for visit in visits.allObjects where visit.server == server { visit.left = true }
    }

    /// Forgetting or replacing a key also retires outstanding requests.
    public static func forget(_ server: UUID) {
        for visit in visits.allObjects where visit.server == server { visit.superseded = true }
    }

    public func confirm() -> Bool {
        guard !superseded, !left else { return false }
        for old in Self.visits.allObjects where old.server == server && old.order < order {
            old.superseded = true
        }
        revoked = false
        return true
    }

    public func signOut(stopped: Bool, erase: (Erasure) -> Void) {
        guard !superseded, !revoked else { return }
        revoked = true
        erase(stopped || left ? .previous : .current)
        // Reading positions must see the disk erasure before discarding their copy.
        for visit in Self.visits.allObjects where visit.server == server && !visit.superseded && !visit.revoked {
            visit.revoked = true
            visit.discardCopy?()
        }
    }
}

/// A locked folder can outlive the sign-out. Remember only that the copy
/// must go, so reopening the app cannot put an old send back on the queue.
@MainActor public struct OfflineRemoval {
    private let key: String

    public init(server: UUID) { key = "offline-removal-" + server.uuidString }

    public var available: Bool { !UserDefaults.standard.bool(forKey: key) }

    public func erase(_ remove: () throws -> Void) {
        do {
            try remove()
        } catch CocoaError.fileNoSuchFile {
            // Already removed.
        } catch {
            UserDefaults.standard.set(true, forKey: key)
            return
        }
        UserDefaults.standard.removeObject(forKey: key)
    }

    public func retry(_ remove: () throws -> Void) {
        if !available { erase(remove) }
    }
}
