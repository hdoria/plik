import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Pressable, ScrollView, Text, View, useWindowDimensions, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { Refusal, useStore } from '../app/Store';
import { deepEqual, type Routine } from '../core/Models';
import type { Intent } from '../core/FormDrafts';
import { RoutineClock } from '../core/RoutineClock';
import { RoutineDesk } from '../core/RoutineDesk';
import { RoutineForm, newRoutine, type RoutineFields } from '../core/RoutineForm';
import { L10n, t } from '../ui/L10n';
import { Over } from '../ui/Over';
import { Confirm } from '../ui/Scaffolds';
import { alpha, body, display, useTheme } from '../ui/Theme';
import { RoutineModel } from './RoutineModel';
import { RoutineSources } from './RoutineSources';
import { RoutineWebhook, useRoutineWebhook } from './RoutineWebhook';
import {
  FormButton,
  FormColumn,
  FormError,
  FormField,
  FormPicker,
  FormRow,
  FormSection,
  FormSheet,
  FormToggle,
  rememberHaptics,
} from './TeamKit';

/**
 * A routine, made or changed: who does it, where it posts, what it's asked, and when: at set
 * times. One that something else starts keeps what starts it. (RoutineEditor)
 */
export function RoutineEditor({ existing: opened, onDismiss }: { existing: Routine | null; onDismiss: () => void }) {
  const store = useStore();
  const [existing, setExisting] = useState(opened);
  const [desk] = useState(() => new RoutineDesk(store, opened));
  const [another, setAnother] = useState(false);
  const T = useTheme();
  const haptics = rememberHaptics();

  const [name, setName] = useState(newRoutine.name);
  const [agentId, setAgentId] = useState(newRoutine.agentId);
  const [place, setPlace] = useState(newRoutine.place);
  const [prompt, setPrompt] = useState(newRoutine.prompt);
  const [model, setModel] = useState(newRoutine.model);
  const [enabled, setEnabled] = useState(newRoutine.enabled);
  const [time, setTime] = useState(newRoutine.time);
  const saving = useRef(false); // at once, before the next drawing
  /** What the person does in the form. While it is saved nothing moves: what isn't sent would be lost when it closes. */
  const unlessSaving = <A extends unknown[]>(change: (...args: A) => void) => (...args: A): void => { if (!saving.current) change(...args); };
  const [days, setDays] = useState(newRoutine.days);
  const [once, setOnce] = useState(newRoutine.once);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [start, setStart] = useState<RoutineFields | null>(null); // as it opened, to know what changed
  const [pickingTime, setPickingTime] = useState(false);
  const webhook = useRoutineWebhook(existing);
  const [leaving, setLeaving] = useState(false); // with the draft kept, over a secret nobody copied
  if (leaving && !webhook?.uncopied) setLeaving(false); // it is gone: another one later doesn't bring the question back
  const leaveForLater = () => {
    if (webhook?.waiting) return;
    if (webhook?.uncopied) setLeaving(true);
    else onDismiss();
  };

  const fields = (): RoutineFields => ({ name, agentId, place, prompt, model, enabled, once, time, days });

  // The channels the chosen agent is in: a routine posts only where its agent is.
  const channels = store.conversations.filter((c) => c.isChannel && c.members.includes(agentId)).sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0));

  const form = new RoutineForm(existing, -new Date().getTimezoneOffset(), start);
  const isChannel = (id: string) => store.conversation(id)?.isChannel === true;

  const show = (f: RoutineFields) => {
    setName(f.name); setAgentId(f.agentId); setPlace(f.place); setPrompt(f.prompt); setModel(f.model); setEnabled(f.enabled);
    setTime(f.time); setDays(f.days); setOnce(f.once);
  };
  useEffect(() => {
    const f = form.opened(store.team[0]?.id, isChannel, store.routines);
    const draft = desk.draft.get();
    show(desk.restored ?? f);
    setStart(desk.original ?? f);
    if (draft && !draft.pending) setError(draft.conflict ? t('A rotina mudou no servidor. Revise as alterações antes de salvar.') : t('Encontrei o original. Confira suas alterações e salve quando quiser.'));
  }, []);
  useEffect(() => {
    if (start && !saving.current) desk.edit(fields());
  }, [start, name, agentId, place, prompt, model, enabled, time, days, once]);

  const preserveSchedule = form.keepsSchedule;
  const nextRun = form.nextRun(fields());

  const choice = desk.choice(fields());
  const save = (intent: Intent = 'save') => {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setError(null);
    store.launch(async () => {
      try {
        const f = fields();
        if (!desk.draft.valid()) return;
        let conversation = intent === 'check' || intent === 'retry' ? desk.draft.get()?.conversation : form.conversation(f, isChannel);
        if (conversation == null) {
          const a = store.agent(agentId);
          conversation = a != null ? await store.dm(a) : null;
          if (conversation == null) throw new Refusal(t('Não consegui abrir a conversa com esse agente.'));
        }
        await desk.save(form, f, conversation, store.routines, intent);
        if (!desk.draft.valid() || desk.status === 'clear') return;
        if (desk.status === 'storage') {
          setError(t('Não consegui guardar o rascunho neste aparelho. Mantenha o formulário aberto.'));
          return;
        }
        if (desk.status === 'occupied') {
          setError(t('Já existe uma edição pendente do original. Salve ou descarte essa edição e confira este rascunho novamente.'));
          return;
        }
        if (desk.status === 'unknown') {
          setError(t('Não consegui confirmar o salvamento. Seu texto continua aqui.'));
          return;
        }
        if (desk.status === 'edit' && desk.recovered) {
          const recovered = desk.recovered;
          setExisting(recovered.item);
          setStart(recovered.start);
          show(recovered.fields);
          setError(recovered.conflict ? t('A rotina mudou no servidor. Revise as alterações antes de salvar.') : t('Encontrei o original. Confira suas alterações e salve quando quiser.'));
          return;
        }
        haptics.success();
        setBusy(false);
        onDismiss();
      } catch (e) {
        if (!desk.draft.valid()) return;
        if (desk.saved) setError(t('Rotina salva. Falta ajustar o horário. Salve de novo para concluir.'));
        else if (desk.status === 'unknown' || !(e instanceof Refusal)) setError(t('Não consegui confirmar o salvamento. Seu texto continua aqui.'));
        else setError(e.why);
      } finally {
        saving.current = false;
        setBusy(false);
      }
    });
  };

  const valid = desk.draft.valid();
  useEffect(() => { if (!valid) onDismiss(); }, [valid]);
  useEffect(() => {
    // Finding it saved closes the sheet: with a secret nobody copied in it, that waits for the person to ask.
    if (start && desk.draft.get()?.pending && store.phase === 'live' && !webhook?.uncopied) save('check');
  }, [start, store.phase]);
  if (!valid) return null;
  return (
    <>
      <FormSheet
        onDismiss={() => { desk.draft.discard(); onDismiss(); }}
        title={existing == null ? t('Nova rotina') : t('Rotina')}
        dirty={!!desk.draft.get() || (start != null && !deepEqual(fields(), start))}
        busy={busy}
        webhook={webhook}
        confirm={choice ? t('Conferir') : t('Salvar')}
        confirmEnabled={!!choice || form.canSave(fields())}
        onConfirm={() => save(choice ? 'check' : 'save')}
      >
        <FormColumn>
          {error != null ? <FormError text={error} /> : null}
          {!busy && desk.draft.get() ? <FormSection>
            {choice === 'retry' ? <FormButton title={t('Tentar novamente')} onClick={() => save('retry')} /> : null}
            {choice === 'confirm' ? <FormButton title={t('Criar outra rotina')} enabled={form.canSave(fields())} onClick={() => setAnother(true)} /> : null}
            <FormButton title={t('Continuar depois')} enabled={!webhook?.waiting} onClick={leaveForLater} />
          </FormSection> : null}
          <FormSection>
            <FormField value={name} onValueChange={unlessSaving(setName)} placeholder={t('Nome (ex.: Resumo da manhã)')} style={body(17, 'semibold')} enabled={!busy} />
            <FormPicker
              title={t('Quem faz')}
              selected={agentId}
              options={store.team.map((a): [string, string] => [a.id, a.name])}
              onSelect={unlessSaving((id: string) => {
                setAgentId(id);
                if (place !== 'dm' && !store.conversations.some((c) => c.id === place && c.isChannel && c.members.includes(id))) setPlace('dm');
              })}
              enabled={!busy}
            />
            <FormPicker
              title={t('Onde posta')}
              selected={place}
              options={[['dm', t('Conversa direta')] as [string, string], ...channels.map((c): [string, string] => [c.id, `# ${c.name}`])]}
              onSelect={unlessSaving(setPlace)}
              enabled={!busy}
            />
          </FormSection>
          <FormSection header={t('O que pedir')}>
            <FormField value={prompt} onValueChange={unlessSaving(setPrompt)} placeholder={t('Ex.: Resuma os e-mails importantes de ontem.')} singleLine={false} minLines={4} enabled={!busy} />
          </FormSection>
          <RoutineModel agentId={agentId} model={model} enabled={!busy} onSelect={unlessSaving(setModel)} />
          {preserveSchedule ? <FormSection header={t('Quando')}>
            <View style={{ gap: 5, paddingVertical: 10 }}>
              <Text style={[body(15),{color:T.text2}]}>{t('Este agendamento avançado será mantido. Para alterar os horários, abra a página completa, em Você.')}</Text>
              {nextRun != null && <Text style={[body(15),{color:T.text}]}>{new Date(nextRun).toLocaleString(L10n.locale, { dateStyle: 'short', timeStyle: 'short', hour12: L10n.hour12 })}</Text>}
            </View>
          </FormSection> : <FormSection header={t('Quando')}>
            <FormRow onClick={unlessSaving(() => setPickingTime(true))} enabled={!busy}>
              <Text style={[body(16), { color: busy ? T.text3 : T.text, flex: 1 }]}>{t('Hora')}</Text>
              <Text style={[body(16, 'medium'), { color: busy ? T.text3 : T.text, backgroundColor: T.chip, borderRadius: 999, overflow: 'hidden', paddingHorizontal: 12, paddingVertical: 6 }]}>
                {clock(time)}
              </Text>
            </FormRow>
            <View style={{ alignSelf: 'stretch', paddingVertical: 8, flexDirection: 'row', gap: 6 }}>
              {[0, 1, 2, 3, 4, 5, 6].map((d) => {
                const on = days.has(d);
                return (
                  <Pressable
                    key={d}
                    onPress={unlessSaving(() => {
                      haptics.selection();
                      setDays((s) => { const n = new Set(s); if (on) n.delete(d); else n.add(d); return n; });
                    })}
                    disabled={busy}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: on, selected: on, disabled: busy }}
                    style={{ opacity: busy ? 0.38 : 1, flex: 1, minHeight: 36, borderRadius: 999, overflow: 'hidden', backgroundColor: on ? T.actionFill : T.bg, alignItems: 'center', justifyContent: 'center' }}
                  >
                    <Text style={[body(15, 'semibold'), { color: on ? '#ffffff' : T.text2 }]}>{dayName(d)}</Text>
                  </Pressable>
                );
              })}
            </View>
            <FormToggle title={t('Só uma vez')} checked={once} onChange={unlessSaving(setOnce)} enabled={!busy} />
            {enabled && days.size > 0 && <View style={{gap: 5, paddingVertical: 10}}>
              <Text style={[body(15,'semibold'), {color:T.text}]}>{t('Previsão no horário local')}</Text>
              {RoutineClock.upcoming(days, time, once).map(date => (
                <Text key={date.getTime()} style={[body(14), {color:T.text2}]}>{date.toLocaleString(L10n.locale, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: L10n.hour12 })}</Text>
              ))}
            </View>}
          </FormSection>}
          {existing != null ? <RoutineSources key={existing.id} routine={existing} choice={start != null ? form.chosen(fields(), isChannel) : null} /> : null}
          {existing != null ? <RoutineWebhook desk={webhook} held={busy} isHeld={() => saving.current} /> : null}
          <FormSection>
            <FormToggle title={t('Ligada')} checked={enabled} onChange={unlessSaving(setEnabled)} enabled={!busy} />
          </FormSection>
          {existing != null ? (
            <FormSection>
              <FormButton title={t('Apagar rotina')} destructive enabled={!busy} onClick={unlessSaving(() => setDeleting(true))} />
            </FormSection>
          ) : null}
        </FormColumn>
      </FormSheet>
      {leaving && webhook?.uncopied ? <Confirm title={t('Fechar sem copiar o segredo?')} message={t('O segredo do webhook não aparece de novo. Se ele se perder, será preciso trocar o endereço e o segredo.')}
        action={t('Fechar mesmo assim')} destructive cancel={t('Voltar')} onDismiss={() => setLeaving(false)} onConfirm={onDismiss} /> : null}
      {another ? <Confirm title={t('Criar outra rotina?')} message={t('O primeiro pedido pode ter sido salvo. Se você continuar, poderá ficar com duas cópias.')}
        action={t('Criar outra rotina')} onDismiss={() => setAnother(false)} onConfirm={() => save('another')} /> : null}
      {pickingTime ? <TimePickerDialog hour={Math.trunc(time / 60)} minute={time % 60} is24Hour={is24HourFormat()} onTimeSet={unlessSaving((h: number, m: number) => setTime(h * 60 + m))} onDismiss={() => setPickingTime(false)} /> : null}
      {deleting && existing != null ? (
        <Confirm
          // The name it has now, not the one being typed.
          title={t('Apagar %@?', store.routines.find((r) => r.id === existing.id)?.name ?? existing.name)}
          action={t('Apagar')}
          destructive
          onDismiss={() => setDeleting(false)}
          onConfirm={unlessSaving(() => {
            store.launch(async () => {
              try {
                await store.removeRoutine(existing.id);
                desk.draft.discard();
                onDismiss();
              } catch (e) {
                if (!(e instanceof Refusal)) throw e;
                setError(e.why);
              }
            });
          })}
        />
      ) : null}
    </>
  );
}

/** Whether the phone writes 13:00 or 1:00 PM. When the OS doesn't report a preference, follow the locale. */
function is24HourFormat(): boolean {
  const hour12 = L10n.hour12;
  if (hour12 !== undefined) return !hour12;
  try {
    return new Intl.DateTimeFormat(L10n.locale, { hour: 'numeric' }).format(new Date(2020, 0, 1, 13, 0)).includes('13');
  } catch {
    return true;
  }
}

/** The words for morning and afternoon, as the phone writes them ("AM", "PM"). */
function dayPeriods(): [string, string] {
  const of = (h: number, fallback: string) => {
    try {
      const parts = new Intl.DateTimeFormat(L10n.locale, { hour: 'numeric', hour12: true }).formatToParts(new Date(2020, 0, 1, h, 0));
      return parts.find((p) => p.type === 'dayPeriod')?.value ?? fallback;
    } catch {
      return fallback;
    }
  };
  return [of(9, 'AM'), of(15, 'PM')];
}

const ROW = 44;
const SHOWN = 5;

/** A column of choices that scrolls and settles on one, in the middle. */
function Wheel({ items, index, onChange, width }: { items: string[]; index: number; onChange: (i: number) => void; width: number }) {
  const T = useTheme();
  const ref = useRef<ComponentRef<typeof ScrollView>>(null);
  const [current, setCurrent] = useState(index);
  useEffect(() => {
    const id = setTimeout(() => ref.current?.scrollTo({ y: index * ROW, animated: false }), 0);
    return () => clearTimeout(id);
  }, []);
  const settle = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const i = Math.max(0, Math.min(items.length - 1, Math.round(e.nativeEvent.contentOffset.y / ROW)));
    if (i !== current) setCurrent(i);
    onChange(i);
  };
  return (
    <View style={{ width, height: ROW * SHOWN }}>
      <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, top: ROW * Math.floor(SHOWN / 2), height: ROW, borderRadius: 12, backgroundColor: T.chip }} />
      <ScrollView
        ref={ref}
        showsVerticalScrollIndicator={false}
        snapToInterval={ROW}
        decelerationRate="fast"
        contentOffset={{ x: 0, y: index * ROW }}
        contentContainerStyle={{ paddingVertical: ROW * Math.floor(SHOWN / 2) }}
        onMomentumScrollEnd={settle}
        onScrollEndDrag={(e) => { if ((e.nativeEvent.velocity?.y ?? 0) === 0) settle(e); }}
        onScroll={(e) => {
          const i = Math.max(0, Math.min(items.length - 1, Math.round(e.nativeEvent.contentOffset.y / ROW)));
          if (i !== current) setCurrent(i);
        }}
        scrollEventThrottle={32}
      >
        {items.map((label, i) => (
          <Pressable
            key={i}
            onPress={() => { ref.current?.scrollTo({ y: i * ROW, animated: true }); setCurrent(i); onChange(i); }}
            accessibilityRole="adjustable"
            style={{ height: ROW, alignItems: 'center', justifyContent: 'center' }}
          >
            <Text style={[display(i === current ? 26 : 20, i === current ? 'bold' : 'medium'), { color: i === current ? T.text : T.text3 }]}>{label}</Text>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}

/**
 * Android's TimePickerDialog, drawn here: the hour and the minute on wheels (and AM/PM when the
 * phone writes 12 hours), Cancelar and OK.
 */
function TimePickerDialog({ hour, minute, is24Hour, onTimeSet, onDismiss }: { hour: number; minute: number; is24Hour: boolean; onTimeSet: (hour: number, minute: number) => void; onDismiss: () => void }) {
  const T = useTheme();
  const { width } = useWindowDimensions();
  const [h, setH] = useState(hour);
  const [m, setM] = useState(minute);
  const two = (n: number) => String(n).padStart(2, '0');
  const hours = is24Hour ? Array.from({ length: 24 }, (_, i) => two(i)) : Array.from({ length: 12 }, (_, i) => String(i === 0 ? 12 : i));
  const minutes = Array.from({ length: 60 }, (_, i) => two(i));
  const periods = dayPeriods();
  const pm = h >= 12;
  return (
    <Over visible transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={onDismiss}>
      <Pressable onPress={onDismiss} accessible={false} style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.32)', alignItems: 'center', justifyContent: 'center' }}>
        <Pressable onPress={() => {}} accessible={false} style={{ width: Math.min(360, Math.max(280, width - 48)), backgroundColor: T.panel, borderRadius: 28, padding: 24 }}>
          <Text accessibilityRole="header" style={[body(14, 'semibold'), { color: T.text2 }]}>{t('Hora')}</Text>
          <Text style={[display(40, 'bold'), { color: T.text, marginTop: 8 }]}>{clock(h * 60 + m)}</Text>
          <View style={{ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 8, marginTop: 16 }}>
            <Wheel
              items={hours}
              index={is24Hour ? h : h % 12}
              width={72}
              onChange={(i) => setH(is24Hour ? i : (i % 12) + (pm ? 12 : 0))}
            />
            <Text style={[display(26, 'bold'), { color: T.text }]}>:</Text>
            <Wheel items={minutes} index={m} width={72} onChange={setM} />
            {!is24Hour ? (
              <Wheel items={periods} index={pm ? 1 : 0} width={72} onChange={(i) => setH((cur) => (cur % 12) + (i === 1 ? 12 : 0))} />
            ) : null}
          </View>
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8, marginTop: 24 }}>
            <Pressable
              onPress={onDismiss}
              accessibilityRole="button"
              android_ripple={{ color: alpha(T.text2, 0.12) }}
              style={{ minWidth: 58, minHeight: 40, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 20, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' }}
            >
              <Text style={[body(16, 'semibold'), { color: T.text2 }]}>{t('Cancelar')}</Text>
            </Pressable>
            <Pressable
              onPress={() => { onDismiss(); onTimeSet(h, m); }}
              accessibilityRole="button"
              android_ripple={{ color: alpha(T.actionText, 0.12) }}
              style={{ minWidth: 58, minHeight: 40, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 20, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' }}
            >
              <Text style={[body(16, 'semibold'), { color: T.actionText }]}>OK</Text>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Over>
  );
}

/** A day's letter, Sunday first, in the app's language. */
function dayName(d: number): string {
  // 1 January 2023 was a Sunday.
  const date = new Date(2023, 0, 1 + d);
  try {
    return new Intl.DateTimeFormat(L10n.locale, { weekday: 'narrow' }).format(date);
  } catch {
    return ['S', 'M', 'T', 'W', 'T', 'F', 'S'][d];
  }
}

/** Minutes since midnight as the phone shows a time. */
function clock(minutes: number): string {
  const h = Math.trunc(minutes / 60);
  const m = minutes % 60;
  const date = new Date(2020, 0, 1, h, m);
  try {
    return new Intl.DateTimeFormat(L10n.locale, { timeStyle: 'short', hour12: L10n.hour12 }).format(date);
  } catch {
    return `${h}:${String(m).padStart(2, '0')}`;
  }
}
