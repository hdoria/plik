import { Pressable, Text, View } from 'react-native';
import { FILE_LIMITS, type FileLimit, type FileOffer, takesTurns } from '../core/AgentFiles';
import { Icon, Icons } from '../ui/Design';
import { t } from '../ui/L10n';
import { body, useTheme } from '../ui/Theme';

const listed = (names: readonly string[]): string => (names.length < 2 ? names.join() : t('%@ e %@', names.slice(0, -1).join(', '), names.at(-1)));

const tooMuch = (over: FileLimit, documents: boolean): string => {
  if (documents) {
    if (over === 'count') return t('Até %lld arquivos por mensagem vão para o agente.', FILE_LIMITS.count);
    if (over === 'size') return t('Cada arquivo enviado ao agente pode ter até %lld MB.', FILE_LIMITS.sizeMB);
    return t('Os arquivos enviados ao agente somam no máximo %lld MB.', FILE_LIMITS.totalMB);
  }
  if (over === 'count') return t('Até %lld imagens e PDFs por mensagem vão para o agente.', FILE_LIMITS.count);
  if (over === 'size') return t('Cada imagem ou PDF enviado ao agente pode ter até %lld MB.', FILE_LIMITS.sizeMB);
  return t('As imagens e os PDFs enviados ao agente somam no máximo %lld MB.', FILE_LIMITS.totalMB);
};

/** What goes, and to where, before the person says so. The page's words (filesWords and filesHint, src/renderer/src). */
const hintOf = (offer: FileOffer): string => {
  if (offer.zip) {
    const zip = t('Só com esta mensagem, o serviço de IA recebe os nomes, os tamanhos e o conteúdo em texto dos arquivos legíveis do ZIP. O ZIP fica fora do computador do agente.');
    if (offer.reach === 'computers') return `${zip} ${t('Os demais anexos vão para o computador do agente. O serviço de IA também recebe as imagens, os PDFs e o que o agente ler nesses arquivos.')}`;
    if (offer.reach === 'seen') return `${zip} ${t('O serviço de IA também recebe as imagens e os PDFs anexados.')}`;
    const read = `${zip} ${t('O serviço de IA também recebe as imagens, os PDFs e o texto dos arquivos Word, das planilhas, dos CSV e dos arquivos de texto.')}`;
    return offer.reach === 'read' ? read : `${read} ${t('Os agentes com computador recebem lá os demais anexos. O serviço de IA recebe o que eles lerem nesses arquivos.')}`;
  }
  if (offer.reach === 'seen') return t('Vão para o serviço de IA só com esta mensagem, nunca com as anteriores.');
  if (offer.reach === 'read') return t('O serviço de IA recebe, só com esta mensagem, as imagens, os PDFs e o texto dos arquivos Word, das planilhas, dos CSV e dos arquivos de texto. Outros tipos só abrem em agente com computador.');
  if (offer.reach === 'mixed') return t('Só com esta mensagem, os agentes com computador recebem lá todos os arquivos. Os outros recebem as imagens, os PDFs e o texto dos arquivos Word, das planilhas, dos CSV e dos arquivos de texto. O serviço de IA recebe tudo isso e o que os agentes lerem no computador.');
  return takesTurns(offer)
    ? t('Vão para o computador dos agentes só com esta mensagem. Enquanto um usa, o outro responde sem rodar código. O serviço de IA recebe as imagens, os PDFs e o que eles lerem nos outros arquivos.')
    : t('Vão para o computador do agente só com esta mensagem. O serviço de IA recebe as imagens, os PDFs e o que o agente ler nos outros arquivos.');
};

const titleOf = (offer: FileOffer): string => {
  const names = listed(offer.agents.map((a) => a.name));
  if (takesTurns(offer)) return t('Enviar os arquivos para %@. Só um por vez roda código', names);
  if (offer.reach !== 'seen') return t('Enviar os arquivos para %@', names);
  return offer.zip ? t('Enviar imagens, PDFs e o conteúdo dos ZIPs para %@', names) : t('Enviar imagens e PDFs para %@', names);
};

/** Above the field: the person lets the agents this message calls have its files, or reads why they can't go. (SendFiles in Chat.swift) */
export function SendFiles({ offer, on, onChange }: { offer: FileOffer; on: boolean; onChange: (on: boolean) => void }) {
  const T = useTheme();
  if (offer.over !== null) return <Text style={[body(12), { color: T.text2, paddingHorizontal: 16 }]}>{offer.zip ? t('Com ZIP, envie até %lld arquivos de no máximo %lld MB cada e %lld MB no total.', FILE_LIMITS.count, FILE_LIMITS.sizeMB, FILE_LIMITS.totalMB) : tooMuch(offer.over, offer.reach !== 'seen')}</Text>;
  const hint = hintOf(offer);
  return (
    <Pressable
      onPress={() => onChange(!on)}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: on }}
      accessibilityHint={hint}
      style={{ alignSelf: 'stretch', minHeight: 44, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 10 }}
    >
      <Icon name={on ? Icons.CheckCircle : Icons.RadioButtonUnchecked} size={22} color={on ? T.accent : T.text3} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[body(14, 'medium'), { color: T.text }]}>{titleOf(offer)}</Text>
        {on || offer.zip ? <Text style={[body(12), { color: T.text2 }]}>{hint}</Text> : null}
      </View>
    </Pressable>
  );
}

/** Under the option: the tick went, and nothing the person did says so. The view is there before it speaks, or a screen reader says nothing. */
export function FilesCleared({ cleared }: { cleared: boolean }) {
  const T = useTheme();
  return (
    <View accessibilityLiveRegion="polite" style={cleared ? { paddingHorizontal: 16 } : { position: 'absolute' }}>
      {cleared ? <Text style={[body(12), { color: T.text2 }]}>{t('Mudou quem receberia os arquivos ou o que pode ir, e a opção de enviar os arquivos foi desmarcada.')}</Text> : null}
    </View>
  );
}
