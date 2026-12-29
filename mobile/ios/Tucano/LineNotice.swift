import SwiftUI
import TucanoCore

/// How the line to the server is, while it isn't up. A conversation keeps the same room for it through reconnects.
private struct LineNotice: View {
    @Environment(Store.self) private var store
    var reservesSpace = false

    var body: some View {
        ZStack {
            if reservesSpace {
                offline.hidden()
                connecting.hidden()
            }
            switch store.phase {
            case .connecting where store.agents.isEmpty: connecting
            case .offline: offline
            default: EmptyView()
            }
        }
        .allowsHitTesting(false)
    }

    private var connecting: some View {
        pill(Label("Conectando ao seu servidor…", systemImage: "antenna.radiowaves.left.and.right"), Theme.text2)
    }

    @ViewBuilder private var offline: some View {
        if store.server.pin != nil {
            // A Tucano on a computer at home: only on its Wi-Fi, with the computer on.
            pill(Label("Longe do computador: só no Wi-Fi de casa. Se ele mudou de rede, leia o QR de novo.", systemImage: "wifi.exclamationmark"), Theme.warn)
        } else {
            pill(Label("Sem conexão: tentando de novo", systemImage: "wifi.exclamationmark"), Theme.warn)
        }
    }

    private func pill(_ words: some View, _ color: Color) -> some View {
        words.font(.footnote.weight(.semibold)).foregroundStyle(color)
            .padding(.horizontal, 14).padding(.vertical, 8)
            .background(.regularMaterial, in: Capsule())
            .padding(.horizontal, 16).padding(.vertical, 6)
    }
}

extension View {
    /// At the bottom it floats. At the top it has a place of its own. Nil leaves it to the screen.
    @ViewBuilder func lineNotice(at edge: VerticalEdge?) -> some View {
        switch edge {
        case .top: safeAreaInset(edge: .top, spacing: 0) { LineNotice(reservesSpace: true) }
        case .bottom: overlay(alignment: .bottom) { LineNotice() }
        case nil: self
        }
    }
}
