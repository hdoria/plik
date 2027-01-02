import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Device from 'expo-device';
import { randomUUID } from 'expo-crypto';
import { useSyncExternalStore } from 'react';
import type { CloudSpace } from '../core/CloudSignIn';
import { delay } from '../core/L';
import { OfflineVisit } from '../core/OfflineVisit';
import { Pairing } from '../core/Pairing';
import { sameURI } from '../core/URI';
import { t } from '../ui/L10n';
import { loadBrands, rememberSpace } from './Brand';
import { Help } from './Help';
import { eraseExports } from './ExportFile';
import { eraseOffline } from './Offline';
import { forgetForms, Secrets } from './Secrets';

/** A Tucano this phone is paired with. Its token is sealed in the Keystore (Secrets), never here. */
export class Server {
  constructor(
    readonly id: string,
    readonly originText: string,
    readonly pin: string | null = null,
  ) {}

  get origin(): string {
    return this.originText;
  }

  get name(): string {
    return Pairing.nameOf(this.origin);
  }

  toJSON(): { id: string; originText: string; pin: string | null } {
    return { id: this.id, originText: this.originText, pin: this.pin };
  }

  static decode(json: unknown): Server | null {
    if (json == null || typeof json !== 'object') return null;
    const o = json as Record<string, unknown>;
    if (typeof o.id !== 'string' || typeof o.originText !== 'string') return null;
    return new Server(o.id, o.originText, typeof o.pin === 'string' ? o.pin : null);
  }
}

/** A computer at home that didn't answer the pairing, even after waiting. */
export class HomeUnreachable extends Error {
  constructor() {
    super(t('Não achei seu computador. Deixe o celular no mesmo Wi-Fi, com o aplicativo aberto no computador, e leia o QR de novo.'));
    this.name = 'HomeUnreachable';
  }
}

const LIST = 'servers.list';

function recordsIn(text: string | null): unknown[] | null {
  if (text === null) return [];
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? parsed as unknown[] : null;
  } catch {
    return null;
  }
}

/**
 * The servers, kept on this phone: the list in AsyncStorage (left out of backups), each token sealed
 * in the Keystore (this device only, never in a backup). (Servers.swift)
 *
 * Made with `await Servers.load()` (the list is read from storage); `useServers(servers)` re-renders
 * a component when the list changes.
 */
export class Servers {
  private _list: readonly Server[] = [];
  /** undefined means storage itself did not answer. */
  private snapshot: string | null | undefined;
  private hidden: unknown[] = [];
  private damaged = false;
  private writes = Promise.resolve();
  private readonly listeners = new Set<() => void>();

  /** Forgetting a server's page sign-in (screens/WebView's forgetServerPage), set by that screen. */
  static forgetPage: (server: Server) => void = () => {};

  private constructor() {}

  static async load(): Promise<Servers> {
    // What the last run left, when the system closed the app before its time to take it out.
    try {
      eraseExports();
    } catch {}
    const servers = new Servers();
    try {
      const text = await AsyncStorage.getItem(LIST);
      servers.snapshot = text;
      const parsed = recordsIn(text);
      if (parsed === null) {
        servers.damaged = true;
      } else {
        const readable: Server[] = [];
        for (const record of parsed) {
          const server = Server.decode(record);
          if (server && Secrets.get(server.id)) readable.push(server);
          else servers.hidden.push(record);
        }
        servers._list = readable;
      }
    } catch {}
    await loadBrands(servers._list.map((s) => s.id));
    return servers;
  }

  get list(): readonly Server[] {
    return this._list;
  }
  private set list(next: readonly Server[]) {
    this._list = next;
    for (const l of [...this.listeners]) l();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** This phone's name, for the server's list of devices ("Pixel 8"). */
  get deviceName(): string {
    const named = Device.deviceName;
    if (named) return named;
    const maker = Device.manufacturer ?? '';
    const model = Device.modelName ?? '';
    return `${maker.charAt(0).toUpperCase()}${maker.slice(1)} ${model}`.trim() || 'Android';
  }

  /**
   * A pairing: a new server, or a new key for one already here. A one-time code is traded at the
   * server first for this phone's own key. Returns the server.
   */
  async add(pairing: Pairing): Promise<Server> {
    if (pairing.invite != null) throw new Pairing.RedeemError.Said(t('Esse é um convite: entre com o seu nome.'));
    const code = pairing.code;
    const key = code != null ? await this.redeem(code, pairing) : (pairing.token ?? '');
    return this.keep(pairing.origin, key, pairing.pin);
  }

  /** The code traded. A computer at home is tried again for a while: the first request may wait on the network. */
  private async redeem(code: string, pairing: Pairing): Promise<string> {
    const until = Date.now() + (pairing.pin == null ? 0 : 20_000);
    for (;;) {
      try {
        return await Pairing.redeem(pairing.origin, code, this.deviceName, { pin: pairing.pin });
      } catch (e) {
        if (!(e instanceof Pairing.RedeemError.Unreachable)) throw e;
        if (pairing.pin == null) throw e;
        if (Date.now() > until) throw new HomeUnreachable();
        await delay(1500);
      }
    }
  }

  /**
   * A key for a server, kept. A computer at home is known by its certificate too: when its address
   * changed, the QR read again updates the one here instead of adding a second.
   */
  async keep(origin: string, key: string, pin: string | null = null): Promise<Server> {
    let earlier: Promise<void>;
    do {
      earlier = this.writes;
      await earlier;
    } while (earlier !== this.writes);
    const originText = String(origin);
    const saved = this.saved();
    const known = saved.find((s) => sameURI(s.origin, originText))
      ?? (pin != null ? saved.find((s) => s.pin === pin) : undefined);
    const server = new Server(known?.id ?? randomUUID(), originText, pin);
    if (known && (this.token(known) !== key || known.origin !== originText)) {
      OfflineVisit.forget(known.id);
      forgetForms(known.id);
      eraseOffline(known.id);
    }
    Secrets.set(server.id, key);
    this.list = [...this.list.filter((s) => s.id !== server.id), server];
    this.save();
    return server;
  }

  at(origin: string): Server | undefined {
    return this.list.find((s) => sameURI(s.origin, origin));
  }

  private saved(): Server[] {
    const ids = new Set(this.list.map((server) => server.id));
    const stored = (recordsIn(this.snapshot ?? null) ?? []).map(Server.decode);
    return [...this.list, ...stored.filter((s): s is Server => s !== null && !ids.has(s.id))];
  }

  /** The directory knows no account already on this phone. Never change one of its keys. */
  addSpace(space: CloudSpace, key: string, current = () => true): Promise<boolean> {
    const adding = this.writes.then(() => this.append(space, key, current)).catch(() => false);
    this.writes = adding.then(() => {});
    return adding;
  }

  private async append(space: CloudSpace, key: string, current: () => boolean): Promise<boolean> {
    const list = this.list;
    if (this.at(space.origin)) return false;
    if (!(await this.readyToWrite())) return false;
    if (!current() || this.list !== list) return false;
    const previous = this.snapshot;
    const old = this.saved().filter((server) => sameURI(server.origin, space.origin));
    if (old.some((server) => !Secrets.isMissing(server.id))) return false;
    const server = new Server(randomUUID(), space.origin);
    const next = [...list, server];
    const hidden = this.retained([...next, ...old]);
    const text = JSON.stringify([...hidden, ...next]);
    let kept = false;
    try {
      Secrets.set(server.id, key);
      if (this.token(server) !== key) return false;
      await AsyncStorage.setItem(LIST, text);
      if (!current() || this.list !== list) {
        // An incoming link or a navigation won while the write was underway.
        if (await AsyncStorage.getItem(LIST) === text) {
          const restored = previous ?? '[]';
          await AsyncStorage.setItem(LIST, restored);
          this.snapshot = restored;
        }
        return false;
      }
      this.snapshot = text;
      this.hidden = hidden;
      kept = true;
      rememberSpace(server.id, space.name);
      this.list = next;
      return true;
    } finally {
      if (!kept) await Secrets.delete(server.id);
    }
  }

  token(server: Server): string | null {
    return Secrets.get(server.id);
  }

  /** Forgetting one: its token, and its page's cookies (WebView). */
  forget(server: Server): void {
    OfflineVisit.forget(server.id);
    forgetForms(server.id);
    eraseOffline(server.id);
    const deleting = Secrets.delete(server.id);
    // A new pairing may now reuse this id. Wait for the old key's deletion before saving its replacement.
    this.writes = this.writes.then(() => deleting);
    try {
      Servers.forgetPage(server);
    } catch {}
    this.list = this.list.filter((s) => s.id !== server.id);
    this.save();
  }

  private async readyToWrite(): Promise<boolean> {
    const previous = this.snapshot;
    if (previous === undefined || await AsyncStorage.getItem(LIST) !== previous) return false;
    if (this.damaged && previous !== null) {
      await AsyncStorage.setItem(LIST + '.unreadable.' + randomUUID(), previous);
      if (await AsyncStorage.getItem(LIST) !== previous) return false;
      this.damaged = false;
    }
    return true;
  }

  private retained(list: readonly Server[]): unknown[] {
    const ids = new Set(list.map((server) => server.id));
    return this.hidden.filter((record) => {
      const decoded = Server.decode(record);
      return !decoded || !ids.has(decoded.id);
    });
  }

  private save(): void {
    const list = this.list;
    this.writes = this.writes.then(async () => {
      if (!(await this.readyToWrite())) return;
      const hidden = this.retained(list);
      const text = JSON.stringify([...hidden, ...list]);
      await AsyncStorage.setItem(LIST, text);
      this.snapshot = text;
      this.hidden = hidden;
    }).catch(() => {});
  }
}

/** The servers' list, re-rendering the component when it changes (Compose's read of servers.list). */
export function useServers(servers: Servers): readonly Server[] {
  return useSyncExternalStore(servers.subscribe, () => servers.list);
}

/** What the person reads when the code didn't work (Kotlin's Pairing.RedeemError.words). */
export function redeemErrorWords(e: Error): string {
  if (e instanceof Pairing.RedeemError.Refused) {
    return t('Esse código já foi usado ou passou do prazo. Gere outro e tente de novo.') + '\n\n' + Help.whereToConnect;
  }
  if (e instanceof Pairing.RedeemError.Unreachable) return t('Não consegui falar com o seu servidor. Confira a internet e tente de novo.');
  if (e instanceof Pairing.RedeemError.Said) return e.why;
  return e.message ?? '';
}
