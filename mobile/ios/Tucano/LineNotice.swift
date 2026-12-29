import SwiftUI
import TucanoCore

/// How the line to the server is, while it isn't up. It floats at an edge of what scrolls, away from the title: at the
/// bottom, over the tab bar, and in a conversation, whose field is there, at the top, under its bar. It takes no room and
/// no touch, so nothing moves under the finger when it comes or goes.
private struct LineNotice: View {
    @Environment(Store.self) private var store

    var body: some View {
        switch store.phase {
        case .connecting where store.agents.isEmpty:
            pill(Label("Conectando ao seu servidor…", systemImage: "antenna.radiowaves.left.and.right"), Theme.text2)
        case .offline where store.server.pin != nil:
            // A Tucano on a computer at home: only on its Wi-Fi, with the computer on.
            pill(Label("Longe do computador: só no Wi-Fi de casa. Se ele mudou de rede, leia o QR de novo.", systemImage: "wifi.exclamationmark"), Theme.warn)
        case .offline:
            pill(Label("Sem conexão: tentando de novo", systemImage: "wifi.exclamationmark"), Theme.warn)
        default: EmptyView()
        }
    }

    private func pill(_ words: some View, _ color: Color) -> some View {
        words.font(.footnote.weight(.semibold)).foregroundStyle(color)
            .padding(.horizontal, 14).padding(.vertical, 8)
            .background(.regularMaterial, in: Capsule())
            .padding(.horizontal, 16).padding(.vertical, 6)
            .allowsHitTesting(false)
    }
}

extension View {
    /// How the line is (LineNotice), over this. Nil: the screen says it itself, over what it has at its bottom.
    @ViewBuilder func lineNotice(at edge: VerticalEdge?) -> some View {
        switch edge {
        case .top: overlay(alignment: .top) { LineNotice() }
        case .bottom: overlay(alignment: .bottom) { LineNotice() }
        case nil: self
        }
    }
}
