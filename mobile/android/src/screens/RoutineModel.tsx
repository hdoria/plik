import { useEffect, useState } from 'react';
import { Text } from 'react-native';
import { useStore } from '../app/Store';
import { decodeChoice, modelName, type AiOptions } from '../core/AiOptions';
import { at, type Message } from '../core/Models';
import { routineModels, type RoutineModelEntry, type RoutineModelNote } from '../core/RoutineModel';
import aiCatalog from '../generated/ai-catalog.json';
import { t } from '../ui/L10n';
import { body, useTheme } from '../ui/Theme';
import { FormPicker, FormSection } from './TeamKit';

// The model of a routine, in its form, and what each run used, under its request (RoutineModel.swift).

function label({ key, name, gone }: RoutineModelEntry): string {
  if (key.length === 0) return name.length === 0 ? t('Herdar do agente') : t('Herdar do agente (%@)', name);
  return gone ? t('%@ · indisponível', name) : name;
}

function said({ kind, name }: RoutineModelNote, agent: string): string {
  switch (kind) {
    case 'own': return t('Usa a mesma conta ou chave do agente. Se este modelo não puder responder, nenhum outro entra no lugar.');
    case 'gone': return t('%@ não pode usar %@ agora, então esta rotina não roda. Escolha outro modelo ou volte ao do agente.', agent, name);
    case 'unknown': return t('O app não conhece o modelo %@. Se %@ não puder usá-lo, esta rotina não roda.', name, agent);
    case 'notConnected': return t('A IA pela qual %@ responde não está conectada aqui, então esta rotina não roda.', agent);
    case 'private': return t('A conta %@, pela qual %@ responde, não atende você, então esta rotina não roda.', name, agent);
    case 'signedOut': return t('A conta %@, pela qual %@ responde, precisa que alguém entre de novo, então esta rotina não roda.', name, agent);
    case 'notYours': return t('Só quem gerencia agentes pode escolher um modelo. Volte ao do agente para esta rotina rodar.');
  }
}

/** `model`: null for its agent's. */
export function RoutineModel({ agentId, model, enabled, onSelect }: { agentId: string; model: string | null; enabled: boolean; onSelect: (model: string | null) => void }) {
  const store = useStore();
  const T = useTheme();
  const [options, setOptions] = useState<AiOptions | null>(null);
  const [unread, setUnread] = useState(false);
  const manages = store.managesAgents && store.serves('aiOptions');

  // Without them the model stays as it is: the rest of the form doesn't wait.
  useEffect(() => {
    if (!manages) return;
    let latest = true;
    void store.aiOptions().then(
      (o) => { if (latest) { setOptions(o); setUnread(false); } },
      () => { if (latest) setUnread(true); },
    );
    return () => { latest = false; };
  }, [store.aiRevision, store.phase === 'live', manages]);

  const agent = store.agent(agentId);
  if (manages && unread && options === null) {
    return (
      <FormSection header={t('Modelo')}>
        <Text style={[body(15), { color: T.text2, paddingVertical: 12 }]}>{t('Não consegui carregar os modelos. A rotina continua com o que tem.')}</Text>
      </FormSection>
    );
  }
  const shown = agent == null ? null : routineModels(aiCatalog, options, { ai: decodeChoice(at(agent.raw, 'ai')), model, manages });
  if (agent == null || shown === null) return null;
  const { note } = shown;
  return (
    <FormSection header={t('Modelo')} footer={note === null ? null : said(note, agent.name)} footerColor={note === null || note.kind === 'own' ? undefined : T.warn} footerSpoken>
      <FormPicker
        title={t('Modelo')}
        selected={model ?? ''}
        options={shown.entries.map((e): [string, string] => [e.key, label(e)])}
        onSelect={(key) => onSelect(key.length === 0 ? null : key)}
        enabled={enabled}
      />
    </FormSection>
  );
}

/** Under a routine's request: the models its run used, whatever the routine has by now. */
export function RanWith({ message: { ranWith } }: { message: Message }) {
  const T = useTheme();
  if (ranWith === null) return null;
  // The same one through another provider is said once.
  const names = [...new Set(ranWith.models.map((id) => modelName(aiCatalog, id)))].join(', ');
  const words = names.length > 0 ? t('Modelo usado: %@', names) : ranWith.unknown ? t('Não há registro do modelo que esta execução usou.') : t('Nenhum modelo foi usado.');
  return <Text style={[body(13), { color: T.text3 }]}>{words}</Text>;
}
