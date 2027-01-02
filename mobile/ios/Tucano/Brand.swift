import Foundation
import TucanoCore

extension BrandNames {
    /// What the app's words say. Offline.erase forgets a server's with the rest, when the access ends.
    static let shared = BrandNames(product: manifest.displayName, kept: Kept(
        read: {
            Known(name: UserDefaults.standard.string(forKey: key($0)), contact: Contact(kept: UserDefaults.standard.string(forKey: contactKey($0))))
        },
        write: { id, said in
            UserDefaults.standard.set(said?.name, forKey: key(id))
            UserDefaults.standard.set(said?.contact.text, forKey: contactKey(id))
            if said == nil { UserDefaults.standard.removeObject(forKey: spaceKey(id)) }
        }
    ))

    private static func key(_ server: UUID) -> String { "brand-" + server.uuidString }
    private static func contactKey(_ server: UUID) -> String { "contact-" + server.uuidString }

    /// Directory names identify spaces in the picker even when every server uses the same brand.
    private static func spaceKey(_ server: UUID) -> String { "space-" + server.uuidString }
    static func rememberSpace(_ server: UUID, name: String) { UserDefaults.standard.set(name, forKey: spaceKey(server)) }
    static func spaceName(_ server: UUID) -> String? { Brand.name(UserDefaults.standard.string(forKey: spaceKey(server))) }

    /// From the product's own manifest: config/product.json, which project.yml puts in the app.
    private static let manifest: (displayName: String, publisher: Publisher) = {
        guard let file = Bundle.main.url(forResource: "product", withExtension: "json"), let data = try? Data(contentsOf: file),
              let said = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], let name = said["displayName"] as? String else {
            preconditionFailure("config/product.json isn't in the app")
        }
        return (name, Publisher(said: said["publisher"]))
    }()

    /// Where this server's people find help and the privacy policy, and who gets a report: the company of the server, or else who
    /// publishes the app, which nobody does until the manifest says so (docs/branding.md).
    func ways(for server: Server) -> Ways { Ways(contact(of: server.id), at: server.origin, publisher: Self.manifest.publisher) }

    /// Asks a server its name and who answers there, in the background: nothing waits for it.
    func renew(_ server: Server) async {
        await renew(server.id) { await Brand.read(origin: server.origin, pin: server.pin) }
    }
}
