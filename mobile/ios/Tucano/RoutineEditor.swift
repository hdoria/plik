import SwiftUI
import TucanoCore
import UIKit

/// A routine, made or changed: who does it, where it posts, what it's asked, and when:
/// at set times. One that something else starts keeps what starts it.
struct RoutineEditor: View {
    let original: Routine?
    init(existing: Routine?) { original = existing }
    @State private var bound: Routine?
    private var existing: Routine? { bound ?? original }
    @State private var intent = FormIntent.save
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss

    @State private var fields = RoutineFields()
    @State private var desk: RoutineDesk? // what went up from this form
    @State private var error: String?
    @State private var busy = false
    @State private var deleting = false
    @State private var start: RoutineFields? // as it opened, to know what changed
    @State private var sources: SourcesShelf?
    @State private var webhook: RoutineWebhookShelf?
    @State private var models = RoutineModelRead()

    private var form: RoutineForm { RoutineForm(existing, start: start) }
    private var choice: RoutineChoice? { start == nil ? nil : form.chosen(fields, isChannel: isChannel) }
    /// The name it has now, not the one being typed.
    private var nameNow: String { store.routines.first { $0.id == existing?.id }?.name ?? existing?.name ?? "" }
    private var dayNames: [String] { Spoken.shared.calendar.veryShortWeekdaySymbols } // Sunday first, in the app's language

    var body: some View {
        NavigationStack {
            Form {
                Group {
                    Section {
                        TextField("Nome (ex.: Resumo da manhã)", text: field(\.name)).font(.headline)
                        Picker("Quem faz", selection: field(\.agentId)) {
                            ForEach(store.team) { a in Text(a.name).tag(a.id) }
                        }
                        Picker("Onde posta", selection: field(\.place)) {
                            Text("Conversa direta").tag("dm")
                            ForEach(channels) { c in Text("# \(c.name)").tag(c.id) }
                        }
                    }
                    Section("O que pedir") {
                        TextEditor(text: field(\.prompt)).frame(minHeight: 110)
                            .overlay(alignment: .topLeading) { if fields.prompt.isEmpty { Text("Ex.: Resuma os e-mails importantes de ontem.").foregroundStyle(Theme.text3).padding(.top, 8).padding(.leading, 5).allowsHitTesting(false) } }
                    }
                    RoutineModelSection(read: models, agentId: fields.agentId, model: field(\.model), busy: busy)
                    when
                }
                .disabled(busy) // not the form, which still scrolls, nor the webhook's secret, which is shown only once
                RoutineSourcesSection(shelf: sources, choice: choice)
                RoutineWebhookSection(shelf: webhook, held: $busy)
                Group {
                    Section { Toggle("Ligada", isOn: field(\.enabled)) }
                    if let error { Section { Text(error).foregroundStyle(Theme.danger) } }
                    if existing != nil {
                        Section { DangerButton("Apagar rotina") { deleting = true } }
                    }
                }
                .disabled(busy)
            }
            .scrollContentBackground(.hidden).background(Theme.bg)
            .sheetTitle(existing == nil ? String(localized: "Nova rotina") : String(localized: "Rotina"))
            .routineSources($sources, of: existing, choice: choice)
            .routineWebhook($webhook, of: existing)
            .routineModels($models)
            .safeAreaInset(edge: .top, spacing: 0) {
                if let desk {
                    FormRecovery(session: desk.session, ready: form.canSave(fields), busy: busy) { choice in
                        intent = choice
                        save()
                    }
                }
            }
            .discardGuard(dirty: (start != nil && fields != start) || desk?.session.pending == true, busy: busy) { desk?.session.discard() }
            .toolbar {
                if desk?.session.pending == true {
                    ToolbarItem(placement: .secondaryAction) { Button("Fechar e manter rascunho") { dismiss() }.disabled(busy) }
                }
                ToolbarItem(placement: .confirmationAction) {
                    SavingButton("Salvar", busy: busy, disabled: !form.canSave(fields) || desk?.session.creating == true || desk?.session.current != true, action: save)
                }
            }
            .confirmationDialog("Apagar \(nameNow)?", isPresented: $deleting, titleVisibility: .visible) {
                Button("Apagar", role: .destructive) {
                    guard !busy else { return }
                    Task {
                        do { if let r = existing { try await store.removeRoutine(r.id) }; desk?.session.discard(); dismiss() } catch { self.error = error.localizedDescription }
                    }
                }
            }
        }
        .tint(Theme.tint)
        .onAppear(perform: fill)
        .onChange(of: fields) { desk?.edited(fields) }
        .onChange(of: desk?.session.current) { if desk?.session.current == false { dismiss() } }
        .onChange(of: fields.agentId) { if fields.place != "dm" && !channels.contains(where: { $0.id == fields.place }) { fields.place = "dm" } }
    }

    /// When it runs, or that what starts it stays.
    @ViewBuilder private var when: some View {
        if form.keepsSchedule {
            Section("Quando") {
                Text("Este agendamento avançado será mantido. Para alterar os horários, abra a página completa, em Você.").font(.callout)
                if let at = form.nextRun(fields) { Text(Date(timeIntervalSince1970: at / 1000).said()) }
            }
        } else {
            Section("Quando") {
                DatePicker("Hora", selection: time, displayedComponents: .hourAndMinute)
                HStack(spacing: 6) {
                    ForEach(0..<7, id: \.self) { d in
                        let on = fields.days.contains(d)
                        Text(dayNames[d]).font(.subheadline.weight(.semibold))
                            .frame(maxWidth: .infinity, minHeight: 36)
                            .foregroundStyle(on ? .white : Theme.text2)
                            .background(on ? Theme.actionFill : Theme.bg, in: Circle())
                            .onTapGesture {
                                guard !busy else { return }
                                UISelectionFeedbackGenerator().selectionChanged()
                                if on { fields.days.remove(d) } else { fields.days.insert(d) }
                            }
                    }
                }
                .opacity(busy ? 0.4 : 1)
                Toggle("Só uma vez", isOn: field(\.once))
                if fields.enabled && !fields.days.isEmpty {
                    VStack(alignment: .leading, spacing: 5) {
                        Text("Previsão no horário local").font(.subheadline.weight(.semibold))
                        ForEach(RoutineClock.upcoming(days: fields.days, minutes: fields.time, once: fields.once), id: \.self) { date in
                            Text(date.said(.dateTime.weekday().day().month().hour().minute()))
                        }
                    }.font(.callout).foregroundStyle(Theme.text2)
                }
            }
        }
    }

    /// What the person writes, picks or turns. While it is saved nothing moves: what isn't sent would be lost when the form closes.
    private func field<V>(_ path: WritableKeyPath<RoutineFields, V>) -> Binding<V> { Binding(get: { fields[keyPath: path] }, set: { if !busy { fields[keyPath: path] = $0 } }) }

    /// The channels the chosen agent is in: a routine posts only where its agent is.
    private var channels: [Conversation] { store.conversations.filter { $0.isChannel && $0.members.contains(fields.agentId) }.sorted { $0.name < $1.name } }

    private func isChannel(_ id: String) -> Bool { store.conversation(id)?.isChannel == true }

    /// The time, on a day the picker can hold.
    private var time: Binding<Date> {
        Binding {
            Calendar.current.date(bySettingHour: fields.time / 60, minute: fields.time % 60, second: 0, of: .now) ?? .now
        } set: {
            guard !busy else { return }
            let c = Calendar.current.dateComponents([.hour, .minute], from: $0)
            fields.time = (c.hour ?? 9) * 60 + (c.minute ?? 0)
        }
    }

    private func fill() {
        guard desk == nil else { return }
        let sending = RoutineDesk(store, drafts: store.forms, existing: original, routines: store.routines)
        desk = sending
        guard sending.session.current else { dismiss(); return }
        refresh(sending)
        if sending.session.pending, sending.session.action != .edit {
            intent = .check
            save()
        }
    }

    private func refresh(_ sending: RoutineDesk) {
        bound = sending.recovered
        let base = form.opened(firstAgent: store.team.first?.id, isChannel: isChannel, routines: store.routines)
        start = base
        fields = sending.rebased(over: base)
    }

    private func save() {
        guard !busy, let sending = desk, sending.session.current else { return }
        busy = true
        error = nil
        let form = form, f = fields, choice = intent
        intent = .save
        Task {
            defer { busy = false }
            do {
                var conversation = form.conversation(f, isChannel: isChannel)
                if choice == .check || choice == .retry { conversation = sending.destination }
                if conversation == nil, let a = store.agent(f.agentId) {
                    conversation = await store.dm(with: a)
                    // openDm can answer before the new conversation reaches the snapshot.
                    if let id = conversation, sending.session.current, store.conversation(id) == nil {
                        await store.reload()
                        if store.conversation(id) == nil { conversation = nil }
                    }
                }
                guard sending.session.current else { return }
                guard let conversation else { throw Refusal(String(localized: "Não consegui abrir a conversa com esse agente.")) }
                let done = try await sending.save(form, f, in: conversation, store.routines, intent: choice)
                guard sending.session.current else { return }
                if done {
                    UINotificationFeedbackGenerator().notificationOccurred(.success)
                    dismiss()
                } else if sending.session.action == .edit {
                    refresh(sending)
                } else if !sending.session.creating {
                    error = String(localized: "Não consegui confirmar se a rotina foi salva. Seu texto continua aqui.")
                }
            } catch {
                guard sending.session.current else { return }
                if error is RoutineDesk.MissingRoutine { self.error = String(localized: "Não encontrei a rotina. Ela pode ter sido apagada ou você pode ter perdido o acesso.") }
                else if sending.saved { self.error = String(localized: "Rotina salva. Falta ajustar o horário. Salve de novo para concluir.") }
                else if let refusal = error as? Refusal { self.error = refusal.localizedDescription }
                else { self.error = String(localized: "Não consegui preparar o salvamento. Tente de novo.") }
            }
        }
    }
}
