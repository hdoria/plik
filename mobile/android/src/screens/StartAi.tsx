import { useEffect, useRef, useState } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import { useStore } from '../app/Store'
import { shownInTest } from '../core/AgentForm'
import { AgentFace } from '../ui/Components'
import { Headline, Icon, Icons, QuietButton, card } from '../ui/Design'
import { t } from '../ui/L10n'
import { body, useTheme } from '../ui/Theme'
import { AddSheet } from './AiAccounts'
import { OnboardingBar } from './StartPieces'

/**
 * Who will talk to the first agent, once the team that came with the installation is in: the answer decides which AI to
 * connect, as on the page (AiStep in src/renderer/src/components/FirstSetup.tsx). `done`: one is connected, here or on
 * another device. `later`: it stays for later. (StartAi.swift)
 */
export function AiStep({ step, of, back, done, later }: { step: number; of: number; back: () => void; done: () => void; later: () => void }) {
  const store = useStore()
  const T = useTheme()
  const [adding, setAdding] = useState<'key' | 'plan' | null>(null)
  const agent = store.agent(store.firstSetup?.agentId ?? '')
  // The agent stays as it was once nothing is missing, while the step goes out.
  const kept = useRef(agent)
  kept.current = agent ?? kept.current
  const name = kept.current?.name ?? t('o agente')
  const lacks = store.lacksAi
  // Not under the sheet: closing that one lets go of a sign-in that may be ending.
  useEffect(() => {
    if (!lacks && adding === null && store.phase !== 'signedOut') done()
  }, [lacks, adding]) // eslint-disable-line react-hooks/exhaustive-deps

  const option = (title: string, about: string, strong: string | null, opens: 'key' | 'plan') => (
    <Pressable onPress={() => setAdding(opens)} accessibilityRole="button" style={[card(T), { flexDirection: 'row', alignItems: 'center', gap: 12 }]}>
      <View style={{ flex: 1, gap: 4 }}>
        <Text style={[body(17, 'bold'), { color: T.text }]}>{title}</Text>
        <Text style={[body(14), { color: T.text2 }]}>{about}</Text>
        {strong !== null ? <Text style={[body(14, 'semibold'), { color: T.text }]}>{strong}</Text> : null}
      </View>
      <Icon name={Icons.ChevronRight} size={20} color={T.text3} />
    </Pressable>
  )
  return (
    <View style={{ flex: 1 }}>
      <View style={{ paddingHorizontal: 24, paddingTop: 8 }}><OnboardingBar back={back} step={step} of={of} /></View>
      <ScrollView style={{ flex: 1, alignSelf: 'stretch' }} contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 16, paddingBottom: 20, gap: 16 }}>
        {kept.current !== null ? <AgentFace agent={kept.current} size={64} /> : null}
        <Headline title={t('Quem vai falar com %@?', name)} subtitle={t('%@ precisa de uma IA para responder. O tipo depende de quem vai usar.', name)} size={28} />
        {option(t('A equipe'), t('Com a chave de API de um provedor, cobrada por uso. Responde a todos, inclusive você.'), null, 'key')}
        {option(t('Só eu, por enquanto'), t('Com a minha assinatura do Claude, ChatGPT ou Grok.'), t('Com ela, %@ não responde à equipe até você liberar a conta para todos.', name), 'plan')}
        {kept.current !== null && shownInTest(kept.current) ? (
          <Text style={[body(14), { color: T.text2 }]}>
            {t('%@ está em teste, como o resto do time que entrou. As pessoas só veem um agente depois que você libera, na página dele.', name)}
          </Text>
        ) : null}
      </ScrollView>
      <View style={{ alignSelf: 'stretch', backgroundColor: T.bg, paddingHorizontal: 24, paddingVertical: 8 }}>
        <QuietButton title={t('Conectar depois')} onClick={later} />
      </View>
      {adding !== null ? <AddSheet only={adding} onDismiss={() => setAdding(null)} /> : null}
    </View>
  )
}
