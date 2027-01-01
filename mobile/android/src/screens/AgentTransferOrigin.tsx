import { Text, View } from 'react-native'
import { type FileOrigin, type FileOut, oneLine } from '../core/AgentTransfer'
import { t } from '../ui/L10n'
import { body, useTheme } from '../ui/Theme'
import { Quoted } from './AgentTransfer'
import { FormSection } from './TeamKit'

// The package of another app, as the page has it (src/renderer/src/components/AgentTransferOut.tsx): which app it
// is from, and what of it doesn't come in, with what the agent goes without here. (AgentTransferOrigin.swift)

export function ComesFrom({ origin }: { origin: FileOrigin }) {
  const T = useTheme()
  if (origin.from !== 'openclaw') return null
  const style = [body(15), { color: T.text, paddingHorizontal: 20 }]
  return (
    <>
      <Text style={style}>{t('Este é um Template do OpenClaw, na versão 1 do formato.')}</Text>
      {origin.out.length > 0 ? <Text style={style}>{t('Veja abaixo o que dele fica de fora.')}</Text> : null}
    </>
  )
}

export function StaysThere({ origin }: { origin: FileOrigin }) {
  if (origin.out.length === 0) return null
  return (
    <FormSection header={origin.from === 'openclaw' ? t('Está no pacote do OpenClaw e não entra') : t('Está no arquivo e não entra')}>
      {origin.out.map((o) => <Out key={o.what} o={o} />)}
    </FormSection>
  )
}

/** The names are the package's, so they go in the box of what a file says. */
function Out({ o }: { o: FileOut }) {
  const T = useTheme()
  const what = goesWithout(o.what)
  return (
    <View style={{ paddingVertical: 10, gap: 6 }}>
      {what !== null ? <Text style={[body(15), { color: T.text }]}>{what}</Text> : null}
      <Quoted text={o.names.map(oneLine).join('\n')} title={what ?? t('Está no arquivo e não entra')} />
      {o.more > 0 ? <Text style={[body(13), { color: T.text2 }]}>{t('E mais %lld.', o.more)}</Text> : null}
    </View>
  )
}

/** Null for a kind this app doesn't know: the names say enough. */
function goesWithout(what: string): string | null {
  switch (what) {
    case 'connections': return t('Conexões. O agente só usa esses serviços depois que você conectar aqui e liberar para ele.')
    case 'plugins': return t('Plugins. O que eles faziam lá, o agente não faz aqui.')
    case 'routines': return t('O que rodava sozinho. Aqui nada roda até você criar uma rotina para isso.')
    case 'skills': return t('Skills que o pacote só cita pelo nome. O agente fica sem elas até alguém adicionar o texto aqui.')
    case 'skill-parts': return t('Arquivos e ajustes destas skills. Só o texto entra, e um passo que precise do resto não funciona.')
    case 'files': return t('Arquivos. O agente não os lê aqui.')
    case 'first-run': return t('A primeira conversa. O agente não começa perguntando o que está lá.')
    case 'settings': return t('Ajustes. Aqui valem os que você escolher na página do agente.')
    case 'unknown': return t('Partes que esta versão não conhece. Veja no OpenClaw o que elas fazem antes de liberar o agente.')
    default: return null
  }
}
