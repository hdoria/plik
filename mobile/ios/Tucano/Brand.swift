import Foundation
import TucanoCore

extension BrandNames {
    /// The name the app's words say. Offline.erase forgets a server's with the rest, when the access ends.
    static let shared = BrandNames(product: product, kept: Kept(
        read: { UserDefaults.standard.string(forKey: key($0)) },
        write: { id, name in
            UserDefaults.standard.set(name, forKey: key(id))
            if name == nil { UserDefaults.standard.removeObject(forKey: spaceKey(id)) }
        }
    ))

    private static func key(_ server: UUID) -> String { "brand-" + server.uuidString }

    /// Directory names identify spaces in the picker even when every server uses the same brand.
    private static func spaceKey(_ server: UUID) -> String { "space-" + server.uuidString }
    static func rememberSpace(_ server: UUID, name: String) { UserDefaults.standard.set(name, forKey: spaceKey(server)) }
    static func spaceName(_ server: UUID) -> String? { Brand.name(UserDefaults.standard.string(forKey: spaceKey(server))) }

    /// From the product's own manifest: config/product.json, which project.yml puts in the app.
    private static var product: String {
        struct Manifest: Decodable { let displayName: String }
        guard let file = Bundle.main.url(forResource: "product", withExtension: "json"),
              let manifest = try? JSONDecoder().decode(Manifest.self, from: Data(contentsOf: file)) else {
            preconditionFailure("config/product.json isn't in the app")
        }
        return manifest.displayName
    }

    /// Asks a server its name, in the background: nothing waits for it.
    func renew(_ server: Server) async {
        await renew(server.id) { await Brand.read(origin: server.origin, pin: server.pin) }
    }
}
