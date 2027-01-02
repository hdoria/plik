import { Fragment, useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  View,
  useWindowDimensions,
  type LayoutRectangle,
} from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { LineNotice } from '../app/LineNotice';
import { useNav, Route, useTabShown } from '../app/Nav';
import { Refusal, useStore, type Store } from '../app/Store';
import { refused } from '../core/InviteDesk';
import {
  obj,
  plain,
  WikiChange,
  WikiIndex,
  WikiReview,
  WikiSource,
  WikiVersion,
  type WikiHit,
  type WikiOp,
  type WikiPage,
  type WikiPageInfo,
} from '../core/Models';
import { type PageChanged, WikiDesk, type WikiHistory } from '../core/WikiDesk';
import { inline, MarkdownView } from '../ui/Components';
import { noWikiUpkeep, wikiModelShown } from '../core/WikiUpkeep';
import { card, GroupLabel, Icon, IconTile, Icons, Pill, PillButton, type IconName } from '../ui/Design';
import { t, tp } from '../ui/L10n';
import { Over } from '../ui/Over';
import { BarAction, Confirm, Screen, Sheet, WholeTitle } from '../ui/Scaffolds';
import { useStanding } from '../ui/Standing';
import { alpha, body, useTheme } from '../ui/Theme';
import { When } from '../ui/When';
import {
  rememberYouSuccess,
  YouAction,
  YouBarIcon,
  YouBarMenu,
  youCopy,
  YouDiscardAsk,
  YouDivider,
  YouErrorLine,
  YouField,
  YouHalfButton,
  YouList,
  YouLoading,
  YouMenuItem,
  YouRow,
  YouRows,
  YouSection,
  YouSegmented,
  YouSmallButton,
  YouSpinner,
  YouSwipe,
  YouSwipeRow,
  YouText,
  YouUnavailable,
  youWords,
  YouSearchField,
} from './YouForms';

// MARK: the wiki (WikiScreens.swift)

/**
 * The team's wiki: what it knows, searchable, by kind. On its own (a pushed screen with its bar), or
 * inside the Time tab (`embedded`: its own search field, and the add button lives by the tab's title,
 * as `WikiAddMenu`).
 */
export function WikiScreen({ embedded = false }: { embedded?: boolean }) {
  const store = useStore();
  const nav = useNav();
  const T = useTheme();
  const [index, setIndex] = useState<WikiIndex | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searched, setSearched] = useState('');
  const [attempt, retry] = useState(0);
  const [hits, setHits] = useState<WikiHit[]>([]);
  const [query, setQuery] = useState('');
  const [failed, setFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const indexNow = useRef(index);
  indexNow.current = index;

  const load = async (alive: () => boolean = () => true) => {
    try {
      const i = await store.wiki();
      if (!alive()) return;
      setIndex(i);
      setFailed(false);
    } catch {
      if (!alive()) return;
      setFailed(indexNow.current == null);
    }
  };
  useEffect(() => {
    setSearched('');
    if (query.length === 0) return;
    let alive = true;
    const wait = setTimeout(() => {
      void (async () => {
        try {
          const found = await store.wikiSearch(query);
          if (!alive) return;
          setHits(found);
          setSearchError(null);
        } catch (e) {
          if (!alive) return;
          setSearchError(t('Não consegui buscar na wiki.') + (e instanceof Refusal ? ' ' + e.why : ''));
        }
        setSearched(query);
      })();
    }, 250);
    return () => { alive = false; clearTimeout(wait); };
  }, [query, attempt, store.wikiRevision]);
  useEffect(() => {
    let alive = true;
    void load(() => alive);
    return () => { alive = false; };
  }, [store.wikiRevision]);

  const i = index;
  let shown: ReactNode;
  if (query.length > 0) {
    shown = searched !== query ? <ActivityIndicator /> : searchError ? (
      <View style={{ gap: 12 }}>
        <Text style={[body(15), { color: T.text2 }]}>{searchError}</Text>
        <Pressable accessibilityRole="button" onPress={() => retry(n => n + 1)}>
          <Text style={[body(16, 'semibold'), {color: T.actionText}]}>{t('Tentar novamente')}</Text>
        </Pressable>
      </View>
    ) : hits.length === 0 ? (
      <Text style={[body(15), { color: T.text3, alignSelf: 'stretch', paddingTop: 30, textAlign: 'center' }]}>{t('Nada na wiki com isso.')}</Text>
    ) : (
      <WikiRows pages={hits.map((h) => [h.title, h.snippet] as const)} markdown open={(title) => nav.open(Route.Wiki(title))} />
    );
  } else if (i != null) {
    shown = (
      <>
        {i.pending > 0 ? (
          <Pressable
            onPress={() => nav.open(Route.WikiChanges)}
            accessibilityRole="button"
            style={{ alignSelf: 'stretch', marginBottom: 22, backgroundColor: T.accentSoft, borderRadius: 22, padding: 14, flexDirection: 'row', alignItems: 'center', gap: 12 }}
          >
            <IconTile icon={Icons.Inbox} size={36} />
            <Text style={[body(15, 'semibold'), { color: T.actionText, flex: 1 }]}>{tp(store.isAdmin ? '%lld mudanças esperando sua aprovação' : '%lld mudanças esperando aprovação', i.pending)}</Text>
            <Icon name={Icons.ChevronRight} size={18} color={T.actionText} />
          </Pressable>
        ) : null}
        {groups(i).map(([kind, pages]) => (
          <View key={`kind:${kind}`} style={{ paddingBottom: 22, gap: 10 }}>
            <GroupLabel text={kind.length > 0 ? kind : t('Páginas')} />
            <WikiRows pages={pages.map((p) => [p.title, p.summary] as const)} markdown={false} open={(title) => nav.open(Route.Wiki(title))} />
          </View>
        ))}
        {i.pages.length === 0 ? (
          <View style={{ paddingTop: 20 }}>
            <YouUnavailable title={t('A wiki está vazia')} icon={Icons.CollectionsBookmark} detail={t('Conforme você conversa com o time, o que vale guardar vira página aqui.')} />
          </View>
        ) : null}
      </>
    );
  } else if (failed) {
    shown = (
      <View style={{ paddingTop: 20 }}>
        <YouUnavailable title={t('Não consegui abrir a wiki')} icon={Icons.WifiOff} />
      </View>
    );
  } else {
    shown = (
      <View style={{ marginTop: 40, minHeight: 60 }}>
        <YouLoading />
      </View>
    );
  }

  const content = (
    <ScrollView
      style={{ flex: 1, backgroundColor: T.bg }}
      contentContainerStyle={{ paddingLeft: 20, paddingRight: 20, paddingTop: embedded ? 8 : 4, paddingBottom: 20 }}
      keyboardShouldPersistTaps="handled"
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => {
            setRefreshing(true);
            void load().finally(() => setRefreshing(false));
          }}
          colors={[T.accent]}
          tintColor={T.accent}
          progressBackgroundColor={T.raised}
        />
      }
    >
      <View style={{ paddingBottom: 16 }}>
        <YouSearchField placeholder={t('Buscar na wiki')} value={query} onChange={setQuery} />
      </View>
      {shown}
    </ScrollView>
  );
  if (embedded) return content;
  return (
    <Screen title={t('Wiki')} onBack={() => nav.back()} actions={<WikiAddMenu />}>
      {content}
    </Screen>
  );
}

/** Java's String.CASE_INSENSITIVE_ORDER: char by char, upper then lower case. */
function caseInsensitive(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  for (let k = 0; k < n; k++) {
    let c1 = a[k];
    let c2 = b[k];
    if (c1 !== c2) {
      c1 = c1.toUpperCase();
      c2 = c2.toUpperCase();
      if (c1 !== c2) {
        c1 = c1.toLowerCase();
        c2 = c2.toLowerCase();
        if (c1 !== c2) return c1.charCodeAt(0) - c2.charCodeAt(0);
      }
    }
  }
  return a.length - b.length;
}

function groups(i: WikiIndex): [string, WikiPageInfo[]][] {
  const by = new Map<string, WikiPageInfo[]>();
  for (const p of i.pages) {
    const list = by.get(p.kind);
    if (list) list.push(p);
    else by.set(p.kind, [p]);
  }
  return [...by.entries()]
    .map(([k, v]): [string, WikiPageInfo[]] => [k, [...v].sort((x, y) => caseInsensitive(x.title, y.title))])
    .sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
}

/** Pages in a soft card, one under the other: the title, a line of what it says. */
function WikiRows({ pages, markdown, open }: { pages: readonly (readonly [string, string])[]; markdown: boolean; open: (title: string) => void }) {
  const T = useTheme();
  return (
    <View style={{ alignSelf: 'stretch', backgroundColor: T.panel, borderRadius: 22, paddingHorizontal: 16, paddingVertical: 4 }}>
      {pages.map(([title, line], k) => (
        <Fragment key={`${k}:${title}`}>
          {k > 0 ? <View style={{ height: 0.5, backgroundColor: T.border }} /> : null}
          <Pressable
            onPress={() => open(title)}
            accessibilityRole="button"
            style={{ alignSelf: 'stretch', minHeight: 52, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 10 }}
          >
            <View style={{ flex: 1, gap: 3 }}>
              <Text style={[body(16, 'semibold'), { color: T.text }]}>{title}</Text>
              {line.length > 0 ? (
                <Text numberOfLines={2} style={[body(14), { color: T.text2 }]}>
                  {markdown ? inline(line, T.text2, () => {}) : line}
                </Text>
              ) : null}
            </View>
            <Icon name={Icons.ChevronRight} size={18} color={T.text3} />
          </Pressable>
        </Fragment>
      ))}
    </View>
  );
}

/** Where an anchor sits on the window, for a menu to drop from it. */
type Frame = { x: number; y: number; width: number; height: number };

/**
 * Material's DropdownMenu: a small raised panel under its anchor (over it when there's no room
 * below, slid in when it would leave the window), closed by a tap outside or back.
 */
function Dropdown({ open, onDismiss, anchor, children }: { open: boolean; onDismiss: () => void; anchor: Frame | null; children?: ReactNode }) {
  const T = useTheme();
  const window = useWindowDimensions();
  const [size, setSize] = useState<LayoutRectangle | null>(null);
  useEffect(() => { if (!open) setSize(null); }, [open]);
  if (!open || anchor == null) return null;
  const margin = 48; // MenuVerticalMargin
  let left = 0;
  let top = 0;
  if (size != null) {
    left = anchor.x;
    if (left + size.width > window.width) left = anchor.x + anchor.width - size.width;
    left = Math.max(0, Math.min(left, window.width - size.width));
    top = anchor.y + anchor.height;
    if (top + size.height > window.height - margin) top = anchor.y - size.height;
    top = Math.max(margin, Math.min(top, window.height - margin - size.height));
  }
  return (
    <Over visible transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={onDismiss}>
      <Pressable style={{ flex: 1 }} onPress={onDismiss} accessible={false} />
      <View
        onLayout={(e) => {
          const l = e.nativeEvent.layout;
          if (size == null || size.width !== l.width || size.height !== l.height) setSize(l);
        }}
        style={{
          position: 'absolute',
          left,
          top,
          opacity: size == null ? 0 : 1,
          minWidth: 112,
          maxWidth: 280,
          maxHeight: window.height - 2 * margin,
          paddingVertical: 8,
          borderRadius: 4,
          backgroundColor: T.raised,
          elevation: 3,
          shadowColor: '#000',
          shadowOpacity: 0.15,
          shadowRadius: 6,
          shadowOffset: { width: 0, height: 2 },
        }}
      >
        <ScrollView bounces={false}>{children}</ScrollView>
      </View>
    </Over>
  );
}

/** Material's DropdownMenuItem with a leading icon. */
function MenuEntry({ title, icon, onClick }: { title: string; icon: IconName; onClick: () => void }) {
  const T = useTheme();
  return (
    <Pressable
      onPress={onClick}
      accessibilityRole="menuitem"
      android_ripple={{ color: alpha(T.text, 0.12) }}
      style={{ minHeight: 48, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 12 }}
    >
      <Icon name={icon} size={24} color={T.text} />
      <Text style={[body(16), { color: T.text, paddingRight: 12 }]}>{title}</Text>
    </Pressable>
  );
}

/** A file the person picked: its name and its bytes (as base64, the way the call sends them). */
async function readPicked(): Promise<[string, string] | null> {
  try {
    const result = await DocumentPicker.getDocumentAsync({ type: '*/*', copyToCacheDirectory: true });
    if (result.canceled) return null;
    const asset = result.assets[0];
    if (asset == null) return null;
    const name = asset.name || asset.uri.split('/').filter((s) => s.length > 0).pop() || 'file';
    const data = await new File(asset.uri).base64();
    return [name, data];
  } catch {
    return null;
  }
}

/**
 * What to add to the wiki, and its other places: a note, a link or a file for the curator, the
 * changes waiting, the review, the sources, the wiki's model. The "+" round button, or an anchor of
 * the caller's (`anchor` gets the way to open the menu).
 */
export function WikiAddMenu({ anchor, onAdd }: { anchor?: ((open: () => void) => ReactNode) | null; onAdd?: (kind: 'note' | 'link') => void } = {}) {
  const store = useStore();
  const nav = useNav();
  const T = useTheme();
  const success = rememberYouSuccess();
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState<string | null>(null); // note, link
  const add = onAdd ?? setAdding;
  const [frame, setFrame] = useState<Frame | null>(null);
  const box = useRef<ComponentRef<typeof View>>(null);

  const show = () => {
    const v = box.current;
    if (v == null) { setFrame(null); setOpen(true); return; }
    v.measureInWindow((x, y, width, height) => {
      setFrame({ x, y, width, height });
      setOpen(true);
    });
  };
  const file = () => {
    void (async () => {
      const picked = await readPicked();
      if (picked == null) return;
      const [name, data] = picked;
      store.launch(async () => {
        try {
          await store.addWikiFile(name, data);
          success();
        } catch (e) {
          store.problem = youWords(e);
        }
      });
    })();
  };
  const close = () => setOpen(false);

  return (
    <>
      <View ref={box} collapsable={false}>
        {anchor != null ? anchor(show) : <YouBarIcon icon={Icons.Add} label={t('Adicionar à wiki')} onClick={show} />}
      </View>
      <Dropdown open={open} onDismiss={close} anchor={frame}>
        <Text style={[body(12, 'semibold'), { color: T.text3, paddingHorizontal: 16, paddingVertical: 6 }]}>{t('Mandar pro curador')}</Text>
        <MenuEntry title={t('Nota')} icon={Icons.EditNote} onClick={() => { close(); add('note'); }} />
        <MenuEntry title={t('Link')} icon={Icons.Link} onClick={() => { close(); add('link'); }} />
        <MenuEntry title={t('Arquivo')} icon={Icons.Description} onClick={() => { close(); file(); }} />
        <View style={{ height: 1, backgroundColor: T.border }} />
        <MenuEntry title={t('Mudanças')} icon={Icons.Inbox} onClick={() => { close(); nav.open(Route.WikiChanges); }} />
        <MenuEntry title={t('Revisão')} icon={Icons.AutoMirrored.Rounded.ManageSearch} onClick={() => { close(); nav.open(Route.WikiReview); }} />
        <MenuEntry title={t('Fontes')} icon={Icons.FormatQuote} onClick={() => { close(); nav.open(Route.WikiSources); }} />
        <MenuEntry title={t('Modelo da wiki')} icon={Icons.AutoMirrored.Rounded.ListAlt} onClick={() => { close(); nav.open(Route.WikiSchema); }} />
      </Dropdown>
      {adding != null ? <WikiAddSheet kind={adding} onDismiss={() => setAdding(null)} /> : null}
    </>
  );
}

/** A page, to read: its links go to their pages, and who cites it is at the end. */
export function WikiPageScreen({ title }: { title: string }) {
  const store = useStore();
  const nav = useNav();
  const T = useTheme();
  const [page, setPage] = useState<WikiPage | null>(null);
  const [missing, setMissing] = useState(false);
  const [failed, setFailed] = useState<string | null>(null); // couldn't ask, or the server said no: not the same as a page that doesn't exist
  // Each over the page as it was when it was asked for: news of the page still comes in behind it.
  const [editing, setEditing] = useState<WikiPage | null>(null);
  const [removing, setRemoving] = useState<WikiPage | null>(null);
  const [changed, setChanged] = useState<PageChanged | null>(null); // someone changed it before it was deleted
  const [busy, hold] = useHold();
  const away = useAway();
  const [attempt, setAttempt] = useState(0);
  const pageNow = useRef(page);
  pageNow.current = page;
  const live = store.phase === 'live';

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const p = await store.wikiPage(title);
        if (!alive) return;
        setPage(p);
        setMissing(false);
        setFailed(null);
      } catch (e) {
        if (!alive || !(e instanceof Refusal)) return;
        const empty = e.why === t('Resposta vazia do servidor.') || e.why === t('Resposta inesperada do servidor.') || e.why === t('vazio');
        if (e.offline) {
          if (pageNow.current == null) setFailed(t('Sem conexão com o seu servidor.'));
        } else if (empty) {
          setMissing(true); // the server answered null: no page by that title
        } else if (pageNow.current == null) {
          setFailed(e.why);
        }
      }
    })();
    return () => { alive = false; };
  }, [store.wikiRevision, live, attempt]);

  const remove = (seen: WikiPage) => {
    store.launch(() => hold(async () => {
      try {
        const end = await store.wikiDesk.remove(seen);
        if (end === null) {
          store.problem = onItsWay();
          return;
        }
        if (store.problem === onItsWay()) store.problem = null; // said by another screen of the page, and over now
        store.wikiRevision++;
        if (end === 'done') nav.close(Route.Wiki(title));
        else if (end === 'unsure') store.problem = store.phase === 'signedOut' ? null : t('Não deu para saber se a página foi apagada. Confira antes de tentar de novo.');
        else if (away.current) store.problem = t('Não consegui apagar %@. A página mudou depois que você a abriu.', title);
        else setChanged(end);
      } catch (e) {
        store.problem = e instanceof Refusal && !e.offline ? `${t('Não consegui apagar.')} ${e.why}` : t('Não consegui apagar.');
      }
    }));
  };

  const p = page;
  let shown: ReactNode;
  if (p != null) {
    shown = (
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 20, gap: 16 }}>
        <View style={{ gap: 6 }}>
          {p.kind.length > 0 ? (
            <View style={{ alignSelf: 'flex-start' }}>
              <Pill text={p.kind} color={T.actionText} />
            </View>
          ) : null}
          <Text selectable style={[body(32, 'bold'), { color: T.text }]}>{p.title}</Text>
          <Text style={[body(12), { color: T.text3 }]}>{t('Atualizada %@', When.ago(p.updatedAt))}</Text>
        </View>
        <MarkdownView text={p.body} size={17} />
        {p.backlinks.length > 0 ? (
          <View style={[card(T), { alignSelf: 'stretch', gap: 8 }]}>
            <Text style={[body(17, 'semibold'), { color: T.text }]}>{t('Citada em')}</Text>
            <FlowLinks titles={p.backlinks} />
          </View>
        ) : null}
      </ScrollView>
    );
  } else if (missing) {
    shown = (
      <View style={{ paddingTop: 40 }}>
        <YouUnavailable title={t('Essa página ainda não existe')} icon={Icons.QuestionMark} detail={t('Ela é citada, mas ninguém escreveu ainda.')} />
      </View>
    );
  } else if (failed != null) {
    shown = (
      <View style={{ paddingTop: 40 }}>
        <YouUnavailable title={t('Não consegui abrir')} icon={Icons.WifiOff} detail={failed} action={t('Tentar de novo')} onAction={() => setAttempt((a) => a + 1)} />
      </View>
    );
  } else {
    shown = (
      <View style={{ alignSelf: 'stretch', paddingTop: 80, alignItems: 'center' }}>
        <YouSpinner />
      </View>
    );
  }

  return (
    <>
      <Screen
        title=""
        onBack={() => nav.back()}
        actions={
          busy ? <YouSpinner style={{ margin: 12 }} /> : p != null ? (
            <YouBarMenu
              icon={Icons.MoreHoriz}
              label={t('Mais')}
              items={[
                new YouMenuItem(t('Editar'), Icons.Edit, false, () => setEditing(p)),
                new YouMenuItem(t('Histórico'), Icons.History, false, () => nav.open(Route.WikiHistory(p.title))),
                new YouMenuItem(t('Apagar página'), Icons.Delete, true, () => setRemoving(p)),
              ]}
            />
          ) : null
        }
      >
        {shown}
      </Screen>
      {removing != null ? (
        <Confirm
          title={t('Apagar %@?', title)}
          message={t('Fica no histórico; dá pra voltar.')}
          action={t('Apagar')}
          destructive
          onDismiss={() => setRemoving(null)}
          onConfirm={() => remove(removing)}
        />
      ) : null}
      {changed?.now != null ? (
        <PageChangedAsk
          message={t('Esta página recebeu uma mudança depois que você a abriu. Se apagar, essa mudança sai junto. Tudo fica no histórico.')}
          action={t('Apagar mesmo assim')}
          cancel={t('Ver a página')}
          onDismiss={() => setChanged(null)}
          onConfirm={() => { if (changed.now != null) remove(changed.now); }}
        />
      ) : null}
      {editing != null ? <WikiEditor page={editing} saved={(saved) => setPage(saved)} onDismiss={() => setEditing(null)} /> : null}
    </>
  );
}

/** Someone changed the page first: nothing was done, and the person says whether to do it over that change. */
function PageChangedAsk({ gone = false, ...ask }: { gone?: boolean; message: string; action: string; cancel?: string; onDismiss: () => void; onConfirm: () => void }) {
  return <Confirm title={gone ? t('A página foi apagada') : t('A página mudou')} destructive={!gone} {...ask} />;
}

/** Whether this screen is gone, or under another one: what an answer that comes after asks would show over that one. */
function useAway(): { readonly current: boolean } {
  const shown = useTabShown();
  const away = useRef(!shown);
  useEffect(() => {
    away.current = !shown;
    return () => { away.current = true; };
  }, [shown]);
  return away;
}

/** One thing at a time in this screen: a second tap does nothing, and the wait ends with the answer to the first. */
function useHold(): [busy: boolean, hold: (work: () => Promise<void>) => Promise<void>] {
  const [busy, setBusy] = useState(false);
  const held = useRef(false);
  const hold = async (work: () => Promise<void>) => {
    if (held.current) return;
    held.current = true;
    setBusy(true);
    try {
      await work();
    } finally {
      held.current = false;
      setBusy(false);
    }
  };
  return [busy, hold];
}

/** Another screen of the same page asked for a change that has no answer yet. */
const onItsWay = (): string => t('Já há outra mudança desta página a caminho. Espere ela terminar e tente de novo.');

/** Pages that cite this one, each a link to it. */
export function FlowLinks({ titles }: { titles: readonly string[] }) {
  const nav = useNav();
  const T = useTheme();
  return (
    <View style={{ gap: 8 }}>
      {titles.map((title, k) => (
        <Pressable
          key={`${k}:${title}`}
          onPress={() => nav.open(Route.Wiki(title))}
          accessibilityRole="link"
          style={{ alignSelf: 'flex-start', paddingVertical: 2, flexDirection: 'row', alignItems: 'center', gap: 6 }}
        >
          <Icon name={Icons.Link} size={16} color={T.actionText} />
          <Text style={[body(15), { color: T.actionText }]}>{title}</Text>
        </Pressable>
      ))}
    </View>
  );
}

// MARK: more of the wiki (WikiMore.swift)

/** Giving the curator something to read: a note or a link. It turns them into changes to approve. */
export function WikiAddSheet({ kind, onDismiss }: { kind: string; onDismiss: () => void }) {
  const store = useStore();
  const success = rememberYouSuccess();
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const note = kind === 'note';
  return (
    <Sheet
      onDismiss={onDismiss}
      title={note ? t('Nota pra wiki') : t('Link pra wiki')}
      confirm={t('Mandar')}
      confirmEnabled={!busy && text.trim().length > 0}
      busy={busy}
      onConfirm={() => {
        setBusy(true);
        store.launch(async () => {
          try {
            if (note) {
              await store.addWikiNote(text, title);
            } else {
              await store.addWikiLink(text.trim());
            }
            success();
            store.problem = null;
            onDismiss();
          } catch (e) {
            setError(youWords(e));
          } finally {
            setBusy(false);
          }
        });
      }}
    >
      <ScrollView contentContainerStyle={{ paddingBottom: 24 }} keyboardShouldPersistTaps="handled">
        <YouSection>
          {note ? (
            <>
              <YouField placeholder={t('Título (opcional)')} value={title} onChange={setTitle} />
              <YouDivider />
              <YouField placeholder={t('O que vale guardar')} value={text} onChange={setText} singleLine={false} minLines={5} />
            </>
          ) : (
            <YouField placeholder="https://" value={text} onChange={setText} keyboard="uri" capitalization="none" autocorrect={false} />
          )}
        </YouSection>
        {error != null ? <YouErrorLine text={error} /> : null}
      </ScrollView>
    </Sheet>
  );
}

/** Why the wiki's upkeep isn't this person's now. null: it is. */
const keptFromUpkeep = (store: { phase: string; isAdmin: boolean }) => noWikiUpkeep(store.phase === 'signedOut', store.isAdmin);

/** Whether an answer still belongs to this screen and server session. */
function useWikiVisit(store: Store): () => boolean {
  const visit = store.sessionVisit;
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => { open.current = false; };
  }, []);
  return () => open.current && visit === store.sessionVisit && store.phase !== 'signedOut';
}

function WikiAccessGone() {
  return <YouUnavailable title={t('O acesso a este servidor não vale mais')} icon={Icons.WifiOff} />;
}

/** What the curator read: conversations, notes, links, files, and how many changes each became. */
export function WikiSourcesScreen() {
  const store = useStore();
  const nav = useNav();
  const T = useTheme();
  const [sources, setSources] = useState<WikiSource[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [reading, setReading] = useState<[string, string] | null>(null);
  const live = store.phase === 'live';
  const current = useWikiVisit(store);
  const shown = useTabShown();
  const away = useAway();
  const taps = useRef(0);
  const unopened = useRef<string | null>(null);
  /** A swipe that was on its way when the upkeep stopped being this person's asks nothing of the server. */
  const readAgain = (s: WikiSource) => {
    store.launch(async () => { if (current() && keptFromUpkeep(store) === null) await store.ingestAgain(s.id); });
  };
  /** Only the last one tapped opens, or says why it doesn't, and says it only to who is still on this screen. */
  const open = (s: WikiSource) => {
    store.launch(async () => {
      if (!current()) return;
      const mine = ++taps.current;
      const latest = () => mine === taps.current && current();
      if (store.problem === unopened.current) store.problem = null; // the last tap's, not this one's
      try {
        const read = obj(await store.request('wikiSource', { id: s.id }));
        if (read === undefined) throw new Refusal(t('Resposta vazia do servidor.'));
        if (latest()) setReading([s.title ?? '', plain(read['text']) ?? '']);
      } catch (e) {
        if (latest() && !away.current) store.problem = unopened.current = `${t('Não consegui abrir')}. ${youWords(e)}`;
      }
    });
  };

  useEffect(() => { setSources(null); setFailed(null); setReading(null); }, [store, store.sessionVisit]);
  // Tried when offline too while there is nothing to show: the screen then says why. What was read stays when another reading doesn't come.
  useEffect(() => {
    if (!current() || (!live && sources !== null)) return;
    let alive = true;
    setFailed(null);
    void (async () => {
      try {
        const list = await store.request('wikiSources', {}, WikiSource.list);
        if (alive && current()) setSources([...list].sort((a, b) => (b.addedAt ?? 0) - (a.addedAt ?? 0)));
      } catch (e) {
        if (alive && current()) setFailed(youWords(e));
      }
    })();
    return () => { alive = false; };
  }, [store, store.sessionVisit, store.wikiRevision, live, store.phase === 'signedOut', attempt]);

  if (store.phase === 'signedOut') {
    return <Screen title={t('Fontes')} onBack={() => nav.back()}><WikiAccessGone /></Screen>;
  }

  const status = (s: WikiSource): string => {
    switch (s.status) {
      case 'reading': return t('Lendo…');
      case 'failed': return s.error ?? t('Falhou');
      default: {
        const parts: string[] = [];
        if (s.addedAt != null) parts.push(When.ago(s.addedAt));
        if (s.changes != null) parts.push(s.changes === 1 ? t('%lld mudança', s.changes) : t('%lld mudanças', s.changes));
        return parts.join(' · ');
      }
    }
  };

  const list = sources ?? [];
  return (
    <>
      <Screen title={t('Fontes')} onBack={() => nav.back()}>
        <View style={{ flex: 1 }}>
          <YouList>
            {list.length > 0 ? (
              <YouSection>
                <YouRows
                  items={list}
                  keyOf={(s: WikiSource) => s.id}
                  row={(s: WikiSource) => (
                    <YouSwipeRow end={keptFromUpkeep(store) === null ? new YouSwipe(t('Ler de novo'), Icons.Refresh, T.againFill, () => readAgain(s)) : null}>
                      <YouRow onClick={() => open(s)}>
                        <Icon name={sourceIcon(s.kind)} size={22} color={T.accent} />
                        <View style={{ flex: 1, gap: 2 }}>
                          <Text numberOfLines={2} style={[body(15, 'medium'), { color: T.text }]}>{s.title ?? t('Fonte')}</Text>
                          <Text style={[body(12), { color: s.status === 'failed' ? T.danger : T.text3 }]}>{status(s)}</Text>
                        </View>
                      </YouRow>
                    </YouSwipeRow>
                  )}
                />
              </YouSection>
            ) : null}
            {sources != null && sources.length === 0 ? (
              <View style={{ paddingTop: 40 }}>
                <YouUnavailable title={t('Nenhuma fonte ainda')} icon={Icons.Inbox} />
              </View>
            ) : null}
            {sources == null && failed != null ? (
              <View accessibilityLiveRegion="polite" style={{ paddingTop: 40 }}>
                <YouUnavailable title={t('Não consegui abrir')} icon={Icons.WifiOff} detail={failed} action={t('Tentar de novo')} onAction={() => setAttempt((a) => a + 1)} />
              </View>
            ) : null}
          </YouList>
          {sources == null && failed == null ? (
            <View pointerEvents="none" style={{ position: 'absolute', left: 0, top: 0, right: 0, bottom: 0 }}>
              <YouLoading />
            </View>
          ) : null}
        </View>
      </Screen>
      {/* A sheet goes over every tab: one that comes after the person left waits for them here. */}
      {reading != null && shown ? (
        <Sheet onDismiss={() => setReading(null)} title={reading[0]} cancel={t('Fechar')} titleScrolls>
          <ScrollView contentContainerStyle={{ padding: 20 }}>
            <WholeTitle style={{ paddingHorizontal: 0, paddingBottom: 12 }} />
            <MarkdownView text={reading[1]} size={15} />
          </ScrollView>
        </Sheet>
      ) : null}
    </>
  );
}

function sourceIcon(kind: string | null): IconName {
  switch (kind) {
    case 'conversation': return Icons.Forum;
    case 'message': return Icons.ChatBubble;
    case 'note': return Icons.EditNote;
    case 'link': return Icons.Link;
    default: return Icons.Description;
  }
}

/** The wiki's review: what it found broken, missing or not adding up, each with a fix to approve. */
export function WikiReviewScreen() {
  const store = useStore();
  const nav = useNav();
  const T = useTheme();
  const [review, setReview] = useState<WikiReview | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const current = useWikiVisit(store);
  const loads = useRef(0);
  const load = async () => {
    if (!current()) return;
    const mine = ++loads.current;
    const latest = () => mine === loads.current && current();
    setFailed(null);
    try {
      const read = await store.request('wikiReview', {}, WikiReview);
      if (latest()) setReview(read);
    } catch (e) {
      // What was read stays when a newer request fails.
      if (latest() && e instanceof Refusal) setFailed(e.why);
    }
  };
  useEffect(() => { setReview(null); setFailed(null); }, [store, store.sessionVisit]);
  // Try when offline too, and read again when the connection returns.
  useEffect(() => { void load(); }, [store, store.sessionVisit, store.wikiRevision, store.phase === 'live']);

  if (store.phase === 'signedOut') {
    return <Screen title={t('Revisão da wiki')} onBack={() => nav.back()}><WikiAccessGone /></Screen>;
  }

  const word = (k: string | null): string => {
    switch (k) {
      case 'broken': return t('link quebrado');
      case 'missing': return t('página faltando');
      case 'orphan': return t('página solta');
      case 'contradiction': return t('contradição');
      case 'stale': return t('desatualizada');
      case 'duplicate': return t('repetida');
      case 'link': return t('falta um link');
      case 'log': return t('parece um registro');
      default: return k ?? '';
    }
  };

  const running = review?.running === true;
  const findings = review?.findings ?? null;
  const mine = keptFromUpkeep(store) === null;
  /** A tap that was on its way when the upkeep stopped being this person's asks nothing of the server. */
  const tend = (work: () => Promise<void>) => {
    store.launch(async () => {
      if (!current() || keptFromUpkeep(store) !== null) return;
      await work();
      await load();
    });
  };
  return (
    <Screen title={t('Revisão da wiki')} onBack={() => nav.back()}>
      <YouList refresh={load}>
        {mine || review?.at != null || review?.error != null ? (
          <YouSection>
            {mine ? (
              <YouAction
                title={running ? t('Revisando…') : t('Revisar agora')}
                icon={Icons.AutoMirrored.Rounded.ManageSearch}
                enabled={!running}
                onClick={() => tend(() => store.runWikiReview())}
              />
            ) : null}
            {review?.at != null ? <YouText text={t('Última revisão: %@', When.ago(review.at))} color={T.text3} size={12} /> : null}
            {review?.error != null ? <YouText text={review.error} color={T.danger} size={12} /> : null}
          </YouSection>
        ) : null}
        {review === null && failed !== null ? (
          <YouUnavailable title={t('Não consegui abrir')} icon={Icons.WifiOff} detail={failed} action={t('Tentar de novo')} onAction={() => void load()} />
        ) : null}
        {findings != null && findings.length > 0 ? (
          <YouSection header={t('O que achou')}>
            <YouRows
              items={findings}
              keyOf={(f) => f.id}
              row={(f) => (
                <View style={{ alignSelf: 'stretch', paddingHorizontal: 16, paddingVertical: 12, gap: 8 }}>
                  <View style={{ alignSelf: 'flex-start' }}>
                    <Pill text={word(f.kind)} color={T.warn} />
                  </View>
                  <MarkdownView text={f.text ?? ''} size={15} />
                  {mine || f.change != null ? (
                    <View style={{ flexDirection: 'row', gap: 8 }}>
                      {mine ? <YouSmallButton title={t('Ignorar')} onClick={() => tend(() => store.dismissFinding(f.id))} /> : null}
                      {f.change != null ? (
                        <PillButton title={t('Ver o conserto')} icon={null} fill={T.actionFill} text="#ffffff" onClick={() => nav.open(Route.WikiChange(f.change!.id))} />
                      ) : null}
                    </View>
                  ) : null}
                </View>
              )}
            />
          </YouSection>
        ) : null}
        {findings != null && findings.length === 0 ? (
          <Text style={[body(16), { color: T.text3, paddingHorizontal: 24, paddingVertical: 12 }]}>{t('Nada pendente.')}</Text>
        ) : null}
      </YouList>
      {review === null && failed === null ? <YouLoading /> : null}
    </Screen>
  );
}

/** The wiki's model: the rules the curator follows (what each kind of page has, how it's named). Only who administers writes it. */
export function WikiSchemaScreen() {
  const store = useStore();
  const nav = useNav();
  const T = useTheme();
  const [text, setText] = useState('');
  const [original, setOriginal] = useState<string | null>(null); // null until it loaded: an editor over nothing would save nothing over the model
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unsure, setUnsure] = useState(false); // a save got no answer: the server may have that text or the one before
  const [attempt, setAttempt] = useState(0);
  const [moved, setMoved] = useState(false); // what wasn't saved was written over a model that somebody changed since
  const [copied, setCopied] = useState<string | null>(null);
  const sending = useRef(false); // at once, before the next drawing: two quick taps save it once
  /** What the person writes. While it is saved nothing moves: what isn't sent would be lost when the screen closes. */
  const write = (v: string) => { if (!sending.current) setText(v); };
  const current = useWikiVisit(store);
  const here = useTabShown();

  useEffect(() => {
    sending.current = false;
    setText('');
    setOriginal(null);
    setFailed(null);
    setBusy(false);
    setError(null);
    setUnsure(false);
    setMoved(false);
    setCopied(null);
  }, [store, store.sessionVisit]);
  useEffect(() => {
    if (!current()) return;
    let alive = true;
    setFailed(null);
    void (async () => {
      try {
        const v = plain(await store.request('wikiSchema')) ?? '';
        if (!alive || !current()) return;
        setOriginal(v);
        setText(v);
      } catch (e) {
        if (alive && current() && e instanceof Refusal) setFailed(e.why);
      }
    })();
    return () => { alive = false; };
  }, [store, store.sessionVisit, store.phase === 'signedOut', attempt]);

  const o = original;
  const changed = text !== o || unsure;
  // What wasn't saved with the person elsewhere, once they are here with the model read. What is being written here stays.
  const waits = here && !busy ? store.modelSaves.unsaved : null;
  useEffect(() => {
    if (waits === null || o === null || !current() || (changed && text !== waits.text)) return;
    const opened = store.openWikiModel(o);
    setText(opened.text);
    setError(opened.why === null ? null : t('Não consegui salvar. %@', opened.why));
    setUnsure((was) => was || opened.unsure);
    setMoved(opened.moved);
  }, [waits, o === null]);
  const no = keptFromUpkeep(store);
  const how = wikiModelShown(no, changed, moved);
  // What came of the last save, when it didn't go or nobody knows. Saving again is offered only to who still can.
  const doubt = t('Não deu para saber se o modelo foi salvo.') + (how === 'write' ? ` ${t('Pode salvar de novo: o mesmo texto não entra duas vezes.')}` : '');
  const said = busy ? null : error ?? (unsure ? doubt : null);
  let shown: ReactNode;
  if (how === 'unavailable') {
    shown = <WikiAccessGone />;
  } else if (original != null && how !== 'write') {
    shown = <WikiModelToRead text={text} error={said} why={no === null ? t('Alguém mudou o modelo da wiki desde que você o abriu.') : t('Só quem administra muda o modelo da wiki.')} unsaved={how === 'unsaved'} />;
  } else if (original != null) {
    shown = (
      <View style={{ flex: 1 }}>
        {said != null ? <View accessibilityLiveRegion="polite"><Text style={[body(13), { color: T.danger, padding: 8 }]}>{said}</Text></View> : null}
        <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled">
          <YouField
            placeholder=""
            value={text}
            onChange={write}
            enabled={!busy}
            singleLine={false}
            mono
            size={15}
            capitalization="none"
            autocorrect={false}
            padding={{ horizontal: 16, vertical: 8 }}
          />
        </ScrollView>
      </View>
    );
  } else if (failed != null) {
    shown = (
      <View style={{ paddingTop: 40 }}>
        <YouUnavailable title={t('Não consegui abrir')} icon={Icons.WifiOff} detail={failed} action={t('Tentar de novo')} onAction={() => setAttempt((a) => a + 1)} />
      </View>
    );
  } else {
    shown = (
      <View style={{ flex: 1 }}>
        <YouLoading />
      </View>
    );
  }

  return (
    <Screen
      title={t('Modelo da wiki')}
      onBack={() => nav.back()}
      actions={
        o == null || how === 'read' || how === 'unavailable' ? null : how === 'unsaved' ? (
          <BarAction title={copied === text ? t('Copiado') : t('Copiar')} onClick={() => { if (current()) { youCopy(text); setCopied(text); } }} />
        ) : (
          <BarAction
            title={t('Salvar')}
            enabled={changed}
            busy={busy}
            onClick={() => {
              const editor = nav.current.at(-1);
              if (editor?.route.kind !== 'wikiSchema') return;
              // A tap that was on its way when the upkeep stopped being this person's asks nothing of the server.
              store.launch(async () => {
                if (sending.current || !current() || keptFromUpkeep(store) !== null) return;
                sending.current = true;
                setBusy(true);
                setError(null);
                const visit = store.sessionVisit;
                const save = store.modelSaves.send(text);
                /** The answer is still of this person's: they have the same access, wherever they are. */
                const theirs = () => visit === store.sessionVisit && keptFromUpkeep(store) === null;
                /** In another tab, on another screen, or in this one opened or drawn again: what is said here isn't seen. */
                const away = () => !current() || nav.current.at(-1) !== editor;
                /** Not waited for on the way out, which may take a minute: who left is told where they are, and finds the text here. */
                const tell = (why: string | null) => store.keepWikiModel(save, {
                  text, over: o, why,
                  told: `${why === null ? t('Não deu para saber se o modelo da wiki foi salvo.') : t('Não consegui salvar o modelo da wiki. %@', why)} ${t('Abra o modelo de novo para ver o que você escreveu.')}`,
                });
                try {
                  const end = await store.saveWikiSchema(text);
                  if (!theirs()) return;
                  if (end === 'unsure') {
                    if (away()) tell(null);
                    else setUnsure(true);
                    return;
                  }
                  if (!current()) return;
                  setUnsure(false);
                  setOriginal(text);
                  nav.closeEntry(editor);
                } catch (e) {
                  if (!theirs()) return;
                  if (away()) tell(youWords(e));
                  else setError(t('Não consegui salvar. %@', youWords(e)));
                } finally {
                  if (current()) {
                    sending.current = false;
                    setBusy(false);
                  }
                }
              });
            }}
          />
        )
      }
    >
      {shown}
    </Screen>
  );
}

/**
 * The model for who doesn't write it, or can't over somebody's change, and why. `unsaved`: it is what they were writing
 * when that changed, only here until they leave. It takes the field's place from the top, so what it says is seen wherever
 * they were in the text.
 */
function WikiModelToRead({ text, error, why, unsaved }: { text: string; error: string | null; why: string; unsaved: boolean }) {
  const T = useTheme();
  return (
    <ScrollView style={{ flex: 1 }}>
      {error != null ? <YouText text={error} color={T.danger} size={13} /> : null}
      <View accessibilityLiveRegion="polite">
        <YouText text={why} />
        {unsaved ? <YouText text={t('Não dá mais para salvar o que você escreveu. O texto fica aqui até você sair: copie se quiser guardar.')} /> : null}
      </View>
      <YouText text={text} color={T.text} mono selectable />
    </ScrollView>
  );
}

/** A page's history: who changed it when, and going back to a version. */
export function WikiHistoryScreen({ title }: { title: string }) {
  const store = useStore();
  const nav = useNav();
  const T = useTheme();
  const [history, setHistory] = useState<WikiHistory | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [open, setOpen] = useState<{ version: WikiVersion; seen: WikiPage | null } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const live = store.phase === 'live';
  const current = useWikiVisit(store);
  useEffect(() => { setHistory(null); setFailed(null); setOpen(null); }, [store, store.sessionVisit]);
  // Tried when offline too while there is nothing to show: the screen then says why. What was read stays when another reading doesn't come.
  useEffect(() => {
    if (!current() || (!live && history !== null)) return;
    let alive = true;
    setFailed(null);
    void (async () => {
      try {
        const read = await store.wikiDesk.history(title);
        if (alive && current()) setHistory(read);
      } catch (e) {
        if (alive && current()) setFailed(e instanceof Refusal ? e.why : t('Resposta inesperada do servidor.'));
      }
    })();
    return () => { alive = false; };
  }, [title, store, store.sessionVisit, live, store.phase === 'signedOut', attempt]);

  if (store.phase === 'signedOut') {
    return <Screen title={t('Histórico')} onBack={() => nav.back()}><WikiAccessGone /></Screen>;
  }

  const by = (who: string | null): string => {
    switch (who) {
      case 'me': return t('Você');
      case 'outside': return t('Em outro app');
      case 'auto': return t('O curador');
      case 'review': return t('A revisão');
      case 'import': return t('Veio do Obsidian');
      case null: return '';
      default: return store.person(who) !== null ? store.name(who) : store.agent(who)?.name ?? t('Um agente');
    }
  };
  return (
    <>
      <Screen title={t('Histórico')} onBack={() => nav.back()}>
        <View style={{ flex: 1 }}>
          <YouList>
            {history !== null && history.versions.length > 0 ? (
              <YouSection>
                <YouRows
                  items={history.versions}
                  keyOf={(v: WikiVersion) => v.id}
                  row={(v: WikiVersion) => {
                    const action = v.action === 'create' ? t('Criada') : v.action === 'edit' ? t('Editada') : v.action === 'delete' ? t('Apagada') : t('Mudou');
                    return (
                      <YouRow onClick={() => setOpen({ version: v, seen: history.page })}>
                        <View style={{ flex: 1, gap: 2 }}>
                          <Text style={[body(15, 'medium'), { color: T.text }]}>{`${action} ${When.ago(v.at)}`}</Text>
                          <Text numberOfLines={2} style={[body(12), { color: T.text3 }]}>{by(v.by) + (v.reason != null ? ` · ${v.reason}` : '')}</Text>
                        </View>
                      </YouRow>
                    );
                  }}
                />
              </YouSection>
            ) : null}
            {history === null && failed !== null ? (
              <View accessibilityLiveRegion="polite" style={{ paddingTop: 40 }}>
                <YouUnavailable title={t('Não consegui abrir')} icon={Icons.WifiOff} detail={failed} action={t('Tentar de novo')} onAction={() => setAttempt((a) => a + 1)} />
              </View>
            ) : null}
          </YouList>
          {history === null && failed === null ? <YouLoading /> : null}
        </View>
      </Screen>
      {open != null ? (
        <WikiVersionSheet
          title={title}
          version={open.version}
          seen={open.seen}
          onDismiss={() => setOpen(null)}
          changed={() => setAttempt((a) => a + 1)}
          restored={() => {
            store.wikiRevision++;
            setOpen(null);
            nav.close(Route.WikiHistory(title));
          }}
        />
      ) : null}
    </>
  );
}

/**
 * One version of a page, to read and go back to, over the page as it was `seen` with it. A refusal shows here, inside
 * the sheet. `changed`: someone changed the page first, and the history has more now.
 */
export function WikiVersionSheet({ title, version, seen, onDismiss, changed, restored }: { title: string; version: WikiVersion; seen: WikiPage | null; onDismiss: () => void; changed: () => void; restored: () => void }) {
  const store = useStore();
  const T = useTheme();
  const [busy, hold] = useHold();
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState<PageChanged | null>(null);
  const restore = (over: WikiPage | null) => {
    store.launch(() => hold(async () => {
      setError(null);
      try {
        const end = await store.wikiDesk.restore(title, version, over);
        if (end === null) return setError(onItsWay());
        if (store.problem === onItsWay()) store.problem = null;
        if (end === 'done') return restored();
        if (end === 'unsure') setError(t('Não deu para saber se a versão voltou. Confira a página antes de tentar de novo.'));
        else setAsking(end);
        changed();
      } catch (e) {
        setError(t('Não consegui voltar a esta versão. %@', youWords(e)));
      }
    }));
  };
  return (
    <>
      <Sheet
        onDismiss={onDismiss}
        title={When.ago(version.at)}
        cancel={null}
        confirm={version.after != null ? t('Voltar a esta') : null}
        busy={busy}
        dismissable={!busy}
        onCancel={() => { if (!busy) onDismiss(); }}
        onConfirm={() => restore(seen)}
      >
        {error != null ? <Text style={[body(13), { color: T.danger, alignSelf: 'stretch', padding: 8 }]}>{error}</Text> : null}
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 20 }}>
          <MarkdownView text={version.after ?? t('(apagada)')} size={15} />
        </ScrollView>
      </Sheet>
      {asking != null ? (
        <PageChangedAsk
          gone={asking.now == null}
          message={asking.now == null
            ? t('Ela foi apagada depois que você abriu o histórico. Se voltar a esta versão, a página é criada de novo.')
            : t('Esta página recebeu uma mudança depois que você abriu o histórico. Se voltar a esta versão, o texto de agora sai da página e fica no histórico.')}
          action={t('Voltar mesmo assim')}
          onDismiss={() => setAsking(null)}
          onConfirm={() => restore(asking.now)}
        />
      ) : null}
    </>
  );
}

// MARK: the changes waiting (WikiReview.swift)

/** Why this person decides none of the wiki's changes now. null: they do. */
const keptFromDeciding = (store: { phase: string; isAdmin: boolean }): string | null =>
  store.phase === 'signedOut' ? t('O acesso a este servidor não vale mais') : !store.isAdmin ? t('Só quem administra decide as mudanças da wiki.') : null;

/**
 * What the curator wants to put in the wiki, waiting for a yes: swipe right to apply, left to discard. Who doesn't
 * administer reads it. `decided`: it is here in place of a change that somebody decided before this person got to it, on
 * a screen that says itself how the line is.
 */
export function WikiChangesScreen({ decided = false }: { decided?: boolean }) {
  const store = useStore();
  const nav = useNav();
  const T = useTheme();
  const success = rememberYouSuccess();
  const [changes, setChanges] = useState<WikiChange[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [state, setState] = useState('pending');
  const stateNow = useRef(state);
  stateNow.current = state;
  const loads = useRef(0);

  /** A tab's list. Only the last load for the current tab and visit counts. */
  const load = async (current = (): boolean => true) => {
    if (store.phase === 'signedOut' || !current()) return;
    const visit = store.sessionVisit;
    const asked = stateNow.current;
    const mine = ++loads.current;
    const shown = () => visit === store.sessionVisit && mine === loads.current && asked === stateNow.current && current();
    try {
      const list = asked === 'pending' ? await store.waitingWikiChanges() : [...(await store.wikiChanges(asked))].sort((a, b) => b.at - a.at);
      if (!shown()) return;
      setChanges(list);
      setFailed(null);
    } catch (e) {
      if (e instanceof Refusal && shown()) setFailed(e.why);
    }
  };
  useEffect(() => { setChanges(null); setFailed(null); }, [store.sessionVisit]);
  useEffect(() => { void load(); }, [state, store.sessionVisit, store.wikiRevision, store.phase === 'live']);

  const out = keptFromDeciding(store);
  /** Decided, it leaves the tab that is open by then, but for the one that lists what it is `now`. */
  const without = (c: WikiChange, now: WikiChange | null) => { if (stateNow.current !== now?.state) setChanges((cs) => cs?.filter((x) => x.id !== c.id) ?? null); };
  /** A swipe belongs to the current visit and can only take effect while this person may decide. */
  const decide = (work: (current: () => boolean) => Promise<void>) => {
    const visit = store.sessionVisit;
    const current = () => visit === store.sessionVisit && keptFromDeciding(store) === null;
    if (current()) store.launch(async () => { if (current()) await work(current); });
  };
  const readDecision = (c: WikiChange, current: () => boolean) => current() ? store.wikiChange(c.id) : Promise.resolve(null);
  const apply = (c: WikiChange) => {
    decide(async (current) => {
      try {
        const done = await WikiDesk.decided('apply', () => store.applyWikiChange(c.id), () => readDecision(c, current));
        if (!current()) return;
        if (done?.state === 'conflict') store.problem = t('A página mudou desde que o curador escreveu essa mudança. Abra pra ver.');
        else {
          if (done?.state === 'applied') success();
          else store.problem = t('Essa mudança já foi decidida.');
          without(c, done);
        }
      } catch (e) {
        if (current()) store.problem = youWords(e);
      }
    });
  };
  const refuse = (c: WikiChange) => {
    decide(async (current) => {
      try {
        const done = await WikiDesk.decided('refuse', () => store.refuseWikiChange(c.id, current), () => readDecision(c, current));
        if (!current()) return;
        if (done?.state !== 'refused') store.problem = t('Essa mudança já foi decidida.');
        without(c, done);
      } catch (e) {
        if (current()) store.problem = youWords(e);
      }
    });
  };

  const undo = (c: WikiChange) => {
    decide(async (current) => {
      await store.undoWikiChange(c.id, current);
      await load(current);
    });
  };
  const redo = (c: WikiChange) => {
    decide(async (current) => {
      let problem: string | undefined;
      try {
        await store.redoWikiChange(c.id);
      } catch (e) {
        problem = refused(e) ? youWords(e) : t('Não deu para saber se deu certo. Confira a lista antes de tentar de novo.');
      }
      await load(current);
      if (current() && problem !== undefined) store.problem = problem;
    });
  };
  /** The change's line. Without a swipe, it neither moves nor offers one to a screen reader. */
  const line = (c: WikiChange) => {
    const may = c.decisions(out === null, state);
    const start = may.includes('apply') ? new YouSwipe(t('Aplicar'), Icons.Check, T.goodFill, () => apply(c)) : null;
    const end = may.includes('refuse') ? new YouSwipe(t('Descartar'), Icons.Close, T.dangerFill, () => refuse(c))
      : may.includes('undo') ? new YouSwipe(t('Desfazer'), Icons.AutoMirrored.Rounded.Undo, T.warnFill, () => undo(c))
      : may.includes('redo') ? new YouSwipe(t('Refazer'), Icons.Refresh, T.againFill, () => redo(c))
      : null;
    return (
      <YouSwipeRow start={start} end={end}>
        <WikiChangeRow change={c} onClick={() => nav.open(Route.WikiChange(c.id))} />
      </YouSwipeRow>
    );
  };

  const list = store.phase === 'signedOut' ? null : changes;
  let shown: ReactNode;
  if (state !== 'pending' && list != null) {
    shown = list.length > 0 ? (
      <YouSection>
        <YouRows items={list} keyOf={(c: WikiChange) => c.id} row={line} />
      </YouSection>
    ) : (
      <Text style={[body(16), { color: T.text3, paddingHorizontal: 24, paddingVertical: 12 }]}>{t('Nada aqui.')}</Text>
    );
  } else if (list != null) {
    shown = list.length === 0 ? (
      <View style={{ paddingTop: 30 }}>
        <YouUnavailable title={t('Nada esperando')} icon={Icons.Verified} detail={out === null ? t('Quando o curador quiser guardar algo novo na wiki, aparece aqui pra você aprovar.') : t('Quando o curador quiser guardar algo novo na wiki, aparece aqui.')} />
      </View>
    ) : (
      <YouSection footer={out === null ? t('Arraste pra direita pra aplicar, pra esquerda pra descartar. Toque pra ver o que muda.') : undefined}>
        <YouRows items={list} keyOf={(c: WikiChange) => c.id} row={line} />
      </YouSection>
    );
  } else if (failed != null) {
    shown = (
      <View style={{ paddingTop: 30 }}>
        <YouUnavailable title={t('Não consegui abrir')} icon={Icons.WifiOff} detail={failed} />
      </View>
    );
  } else {
    shown = (
      <View style={{ alignSelf: 'stretch', paddingTop: 30, alignItems: 'center' }}>
        <YouSpinner />
      </View>
    );
  }

  return (
    <Screen title={t('Mudanças na wiki')} onBack={() => nav.back()}>
      <View style={{ flex: 1 }}>
        <YouList refresh={load}>
          {decided ? <Text style={[body(15), { color: T.text2, paddingHorizontal: 24, paddingVertical: 8 }]}>{t('Essa mudança já foi decidida.')}</Text> : null}
          {out !== null ? <Text style={[body(15), { color: T.text2, paddingHorizontal: 24, paddingVertical: 8 }]}>{out}</Text> : null}
          <View style={{ paddingHorizontal: 16, paddingVertical: 8 }}>
            <YouSegmented
              options={[['pending', t('Esperando')], ['applied', t('Aplicadas')], ['conflict', t('Em conflito')]]}
              selected={state}
              onSelect={(it: string) => {
                setChanges(null);
                setFailed(null);
                stateNow.current = it;
                setState(it);
              }}
            />
          </View>
          {shown}
        </YouList>
        {decided ? <LineNotice edge="bottom" /> : null}
      </View>
    </Screen>
  );
}

/** One change in a list: what it does, to which pages, why, from where. */
export function WikiChangeRow({ change, onClick }: { change: WikiChange; onClick: () => void }) {
  const T = useTheme();
  const ops = [...new Set(change.ops.map((o) => o.op))].sort();
  return (
    <Pressable
      onPress={onClick}
      accessibilityRole="button"
      style={{ alignSelf: 'stretch', backgroundColor: T.panel, paddingHorizontal: 16, paddingVertical: 12, gap: 6 }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        {ops.map((op) => <Pill key={op} text={opWord(op)} color={opColor(T, op)} />)}
        <View style={{ flex: 1 }} />
        <Text style={[body(12), { color: T.text3 }]}>{When.ago(change.at)}</Text>
      </View>
      <Text numberOfLines={2} style={[body(17, 'semibold'), { color: T.text }]}>{change.pages.join(', ')}</Text>
      {change.state === 'conflict' ? <Text style={[body(13, 'semibold'), { color: T.warn }]}>{t('A página mudou depois')}</Text> : null}
      {change.reason != null && change.reason.length > 0 ? (
        <Text numberOfLines={3} style={[body(15), { color: T.text2 }]}>{change.reason}</Text>
      ) : null}
      {change.sourceTitle != null ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          <Icon name={Icons.FormatQuote} size={14} color={T.text3} />
          <Text numberOfLines={1} style={[body(12), { color: T.text3, flexShrink: 1 }]}>{change.sourceTitle}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

function opWord(op: string): string {
  switch (op) {
    case 'create': return t('nova página');
    case 'append': return t('acrescenta');
    case 'replace': return t('troca');
    default: return op;
  }
}

function opColor(T: ReturnType<typeof useTheme>, op: string): string {
  return op === 'replace' ? T.warn : op === 'create' ? T.good : T.actionText;
}

/**
 * One change, in full: each page it writes, what it adds, what it swaps (before and after). `waiting`: opened from what
 * needs this person, so once it is decided the ones that still wait take its place, on this same screen. Who doesn't
 * administer reads it, with that in the place of the buttons.
 */
export function WikiChangeScreen({ id, waiting = false }: { id: string; waiting?: boolean }) {
  const store = useStore();
  const nav = useNav();
  const T = useTheme();
  const success = rememberYouSuccess();
  const [change, setChange] = useState<WikiChange | null>(null);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const deciding = useRef(false);
  const waited = useRef(false);
  const [late, setLate] = useState(false); // it waited when it was opened, and somebody decided it
  const [failed, setFailed] = useState<string | null>(null); // couldn't read it: says nothing of whether it still waits
  const [error, setError] = useState<string | null>(null);
  const live = store.phase === 'live';
  // The second tap of a double one on the change's line falls here, before anything was read.
  const takes = useStanding(change === null ? '' : `${change.id} ${change.state}`);

  const show = (c: WikiChange | null) => {
    const waits = WikiChange.stillWaiting(c) !== null;
    if (waiting && !waits) return setOver(true);
    waited.current ||= waits;
    setLate(waited.current && !waits);
    setChange(c);
    if (c === null) setFailed(waited.current ? t('Essa mudança já foi decidida.') : t('Resposta vazia do servidor.'));
  };
  /** What it is now. While this person decides it, the answer to that is the one that counts. */
  const read = async (alive: () => boolean) => {
    try {
      const c = await store.wikiChange(id);
      if (alive() && !deciding.current) show(c);
    } catch (e) {
      if (alive() && e instanceof Refusal) setFailed(e.why);
    }
  };
  // Someone else may decide it while it is open here.
  useEffect(() => {
    if (over) return;
    let alive = true;
    // Until the line is back, a decision that got no answer still has none.
    if (live) setError(null);
    void read(() => alive);
    return () => { alive = false; };
  }, [id, store.wikiRevision, live]);

  const decide = (apply: boolean) => {
    // A tap that was on its way when this person stopped being an administrator: the buttons are gone, and say why.
    if (keptFromDeciding(store) !== null) return;
    if (!takes()) return;
    setBusy(true);
    setError(null);
    deciding.current = true;
    store.launch(async () => {
      try {
        const done = await (apply ? store.applyWikiChange(id) : store.refuseWikiChange(id));
        if (done?.state !== (apply ? 'applied' : 'refused')) { // in conflict, or somebody decided it first
          deciding.current = false;
          setBusy(false);
          return show(done);
        }
        if (apply) success();
        // Still `deciding`: while this screen goes away, what the wiki says of its own decision isn't news here.
        store.wikiRevision++;
        nav.close(Route.WikiChange(id, waiting));
      } catch (e) {
        setError(youWords(e));
        // Refused because it is over, or with no answer at all: what it is now says which.
        deciding.current = false;
        await read(() => true);
        setBusy(false);
      }
    });
  };

  // It was brought to who decides it: not to who no longer does.
  const out = keptFromDeciding(store);
  if (waiting && out !== null) {
    return (
      <Screen title={t('Mudança')} onBack={() => nav.back()}>
        <View style={{ flex: 1, alignSelf: 'stretch', paddingTop: 40 }}>
          <YouUnavailable title={out} icon={Icons.Lock} />
          <LineNotice edge="bottom" />
        </View>
      </Screen>
    );
  }
  if (over) return <WikiChangesScreen decided />;
  const c = change;
  const may = c?.decisions(out === null) ?? [];
  let shown: ReactNode;
  if (c != null) {
    shown = (
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 20, gap: 16 }}>
        <View style={{ gap: 6 }}>
          <Text style={[body(12, 'semibold'), { color: T.text3 }]}>{c.by === 'me' ? t('Você') : t('O curador')}</Text>
          {c.reason != null && c.reason.length > 0 ? <Text style={[body(17), { color: T.text }]}>{c.reason}</Text> : null}
          {c.sourceTitle != null ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
              <Icon name={Icons.FormatQuote} size={16} color={T.text2} />
              <Text style={[body(13), { color: T.text2, flexShrink: 1 }]}>{t('De: %@', c.sourceTitle)}</Text>
            </View>
          ) : null}
        </View>
        {c.ops.map((op, k) => <OpView key={k} op={op} />)}
        {error != null ? <Text style={[body(15), { color: T.danger }]}>{error}</Text> : null}
        {late ? <Text style={[body(15), { color: T.text2 }]}>{t('Essa mudança já foi decidida.')}</Text> : null}
        {c.state === 'conflict' ? (
          <View style={{ flexDirection: 'row', gap: 6 }}>
            <Icon name={Icons.Warning} size={18} color={T.warn} />
            <Text style={[body(15), { color: T.warn, flexShrink: 1 }]}>{t('A página mudou desde que essa mudança foi escrita: ela não se aplica mais do jeito que está.')}</Text>
          </View>
        ) : null}
      </ScrollView>
    );
  } else if (failed != null) {
    shown = (
      <View style={{ paddingTop: 40 }}>
        <YouUnavailable title={t('Não consegui abrir')} icon={Icons.QuestionMark} detail={failed} />
      </View>
    );
  } else {
    shown = (
      <View style={{ alignSelf: 'stretch', paddingTop: 80, alignItems: 'center' }}>
        <YouSpinner />
      </View>
    );
  }

  return (
    <Screen title={c?.pages[0] ?? t('Mudança')} onBack={() => nav.back()}>
      <View style={{ flex: 1, alignSelf: 'stretch' }}>{shown}<LineNotice edge="bottom" /></View>
      {WikiChange.stillWaiting(c) !== null ? (
        <View style={{ alignSelf: 'stretch', flexDirection: 'row', backgroundColor: T.panel, paddingHorizontal: 20, paddingVertical: 12, gap: 12 }}>
          {may.includes('refuse') ? (
            <View style={{ flex: 1 }}>
              <YouHalfButton title={t('Descartar')} prominent={false} enabled={!busy} onClick={() => decide(false)} />
            </View>
          ) : <Text style={[body(15), { color: T.text2, flex: 1 }]}>{out}</Text>}
          {may.includes('apply') ? (
            <View style={{ flex: 1 }}>
              <YouHalfButton title={t('Aplicar')} prominent enabled={!busy} onClick={() => decide(true)} />
            </View>
          ) : null}
        </View>
      ) : null}
    </Screen>
  );
}

function OpView({ op }: { op: WikiOp }) {
  const T = useTheme();
  let detail: ReactNode;
  switch (op.op) {
    case 'replace':
      detail = (
        <>
          <Text style={[body(12, 'semibold'), { color: T.danger }]}>{t('Sai')}</Text>
          <Text style={[body(15), { textDecorationLine: 'line-through', color: T.text, alignSelf: 'stretch', backgroundColor: alpha(T.danger, 0.08), borderRadius: 10, padding: 10, overflow: 'hidden' }]}>
            {op.old ?? ''}
          </Text>
          <Text style={[body(12, 'semibold'), { color: T.good }]}>{t('Entra')}</Text>
          <Added text={op.new ?? ''} />
        </>
      );
      break;
    case 'append':
      detail = (
        <>
          {op.section != null ? <Text style={[body(12, 'semibold'), { color: T.text2 }]}>{t('Em ## %@', op.section)}</Text> : null}
          <Added text={op.text ?? ''} />
        </>
      );
      break;
    default:
      detail = (
        <>
          {op.kind != null && op.kind.length > 0 ? <Text style={[body(12, 'semibold'), { color: T.text2 }]}>{t('Nova página · %@', op.kind)}</Text> : null}
          <Added text={op.text ?? ''} />
        </>
      );
  }
  return (
    <View style={[card(T), { alignSelf: 'stretch', gap: 10 }]}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Pill text={opWord(op.op)} color={opColor(T, op.op)} />
        <Text style={[body(17, 'semibold'), { color: T.text, flexShrink: 1 }]}>{op.page}</Text>
      </View>
      {detail}
    </View>
  );
}

function Added({ text }: { text: string }) {
  const T = useTheme();
  return (
    <View style={{ alignSelf: 'stretch', backgroundColor: alpha(T.good, 0.08), borderRadius: 10, padding: 10 }}>
      <MarkdownView text={text} size={15} />
    </View>
  );
}

/** A page, to write: the whole Markdown. A save on an older copy is refused (someone changed it meanwhile). */
export function WikiEditor({ page, saved, onDismiss }: { page: WikiPage; saved: (page: WikiPage) => void; onDismiss: () => void }) {
  const store = useStore();
  const T = useTheme();
  const [text, setText] = useState(page.body);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const sending = useRef(false); // at once, before the next drawing: two quick taps save it once
  /** What the person writes. While it is saved nothing moves: what isn't sent would be lost when the sheet closes. */
  const write = (v: string) => { if (!sending.current) setText(v); };
  const dirty = text !== page.body;
  return (
    <>
      <Sheet
        onDismiss={onDismiss}
        title={page.title}
        confirm={t('Salvar')}
        confirmEnabled={dirty}
        titleScrolls
        busy={busy}
        dismissable={!dirty && !busy}
        onCancel={() => { if (!busy) { if (dirty) setAsking(true); else onDismiss(); } }}
        onConfirm={() => {
          if (sending.current) return;
          sending.current = true;
          setBusy(true);
          store.launch(async () => {
            try {
              const p = await store.saveWikiPage(page.title, text, page.kind, page.hash);
              saved(p);
              onDismiss();
            } catch (e) {
              setError(youWords(e));
            } finally {
              sending.current = false;
              setBusy(false);
            }
          });
        }}
      >
        {error != null ? <Text style={[body(13), { color: T.danger, padding: 8 }]}>{error}</Text> : null}
        <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled">
          <WholeTitle />
          <YouField placeholder="" value={text} onChange={write} enabled={!busy} singleLine={false} mono size={16} padding={{ horizontal: 16, vertical: 8 }} />
        </ScrollView>
      </Sheet>
      {asking ? <YouDiscardAsk onDiscard={onDismiss} onDismiss={() => setAsking(false)} /> : null}
    </>
  );
}
