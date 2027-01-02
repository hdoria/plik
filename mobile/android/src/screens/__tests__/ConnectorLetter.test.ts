// A connected service shows the first letter of the name someone gave it, and a letter is what is seen as one.
import { createElement, type ReactElement } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';
import { Connections, type Connection } from '../../core/Connections';
import { ConnectorsScreen } from '../Connectors';
import { clearScreen, onScreen } from './onScreen';

const phone = vi.hoisted(() => ({ store: {} as Record<string, unknown> }));
const named = vi.hoisted(() => (...names: string[]) => Object.fromEntries(names.map((name) => [name, name])));
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }));
vi.mock('react-native', () => named('ScrollView', 'Text', 'View'));
vi.mock('../../app/Links', () => ({}));
vi.mock('../../app/Nav', () => ({ Route: {}, useNav: () => ({}) }));
vi.mock('../../app/Store', () => ({ useStore: () => phone.store }));
vi.mock('../../ui/Design', () => ({ ...named('Icon', 'Pill'), Icons: {} }));
vi.mock('../../ui/L10n', () => ({ L10n: { locale: 'pt-BR' }, t: (text: string) => text }));
vi.mock('../../ui/Scaffolds', () => named('Confirm', 'Screen', 'Sheet', 'WholeTitle'));
vi.mock('../../ui/Theme', () => ({ Theme: { agent: () => '' }, alpha: () => '', body: () => ({}), display: () => ({}), useTheme: () => ({}) }));
vi.mock('../YouForms', () => named('YouAction', 'YouBarIcon', 'YouDivider', 'YouErrorLine', 'YouField', 'YouList', 'YouLoading', 'YouPicker', 'YouRow', 'YouRows', 'YouSection', 'YouSpinner', 'YouText', 'YouUnavailable'));

beforeEach(clearScreen);

test.each([
  ['Linear', 'L'],
  ['🌺 Vendas', '🌺'],
  ['🇧🇷 Vendas', '🇧🇷'],
])('%s is %s', (name, letter) => {
  const connections = Connections.decode({ connections: [{ id: 'x', name, origin: 'https://example.com', auth: 'token', state: 'ready' }] });
  phone.store = { agents: [], connections, managesConnections: true, serves: () => false };
  const rows = onScreen(createElement(ConnectorsScreen)).find(({ type }) => type === 'YouRows')!.props as unknown as { items: Connection[]; row: (c: Connection) => ReactElement };
  clearScreen();
  const [mark] = onScreen(rows.row(rows.items[0]!)).filter(({ type }) => type === 'Text');
  expect(mark!.props.children).toBe(letter);
});
