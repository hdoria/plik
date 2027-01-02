import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect, useSyncExternalStore } from "react";

import { BrandNames, brandName, readBrand } from "../core/Brand";
import { contactText, keptContact } from "../core/Contact";
import type { Contact } from "../core/Contact";
import product from "../generated/product.json";
import type { Store } from "./Store";

const keyOf = (server: string): string => `app:brand-${server}`;
const contactKey = (server: string): string => `app:contact-${server}`;

/** What is written on this phone, in memory: a name is there from the first thing drawn. */
const kept = new Map<string, { name: string | null; contact: string | null }>();

/** A directory name identifies the space in the picker even when every server uses the same brand. */
const spaces = new Map<string, string>();
const spaceKey = (id: string): string => `app:space-${id}`;
export const rememberSpace = (server: string, name: string): void => {
  spaces.set(server, name);
  AsyncStorage.setItem(spaceKey(server), name).catch(() => null);
};
export const spaceName = (server: string): string | null =>
  brandName(spaces.get(server));

/** What the app's words say. Offline.ts erases a server's with the rest, when the access ends. */
export const brand = new BrandNames(product.displayName, {
  read: (server) => {
    const { name = null, contact = null } = kept.get(server) ?? {};
    return { contact: keptContact(contact), name };
  },
  write: (server, said) => {
    if (said === null) {
      kept.delete(server);
      spaces.delete(server);
      AsyncStorage.multiRemove([
        keyOf(server),
        contactKey(server),
        spaceKey(server),
      ]).catch(() => null);
      return;
    }
    const contact = contactText(said.contact);
    kept.set(server, { contact, name: said.name });
    // Without it the next start says the product's name, and nobody answers, until the server does.
    AsyncStorage.multiSet([
      [keyOf(server), said.name],
      [contactKey(server), contact],
    ]).catch(() => null);
  },
});

/** The last answer of each server here, read once, before anything is drawn. */
export const loadBrands = async (servers: readonly string[]): Promise<void> => {
  await Promise.all(
    servers.map(async (server) => {
      try {
        const [name, contact, label] = await Promise.all([
          AsyncStorage.getItem(keyOf(server)),
          AsyncStorage.getItem(contactKey(server)),
          AsyncStorage.getItem(spaceKey(server)),
        ]);
        if (label !== null) {
          spaces.set(server, label);
        }
        if (name !== null || contact !== null) {
          kept.set(server, { contact, name });
        }
      } catch {
        // The product's name, until the server answers.
      }
    })
  );
};

/** The name to say now, for a screen that is drawn again when it changes. */
export const useBrandName = (): string =>
  useSyncExternalStore(brand.subscribe, () => brand.name);

/** Who answers on this server now, for a screen that is drawn again when it changes. */
export const useContact = (server: string): Contact | null =>
  useSyncExternalStore(brand.subscribe, () => brand.contactOf(server));

/** The words follow this server while it is the one open, and ask it again each time its line comes up. */
export const useServerBrand = (store: Store): void => {
  const { id, origin } = store.server;
  const live = useSyncExternalStore(
    store.subscribe,
    () => store.phase === "live"
  );
  useEffect(() => {
    brand.opened(id);
    return () => brand.left(id);
  }, [id, store]);
  useEffect(() => {
    if (live) {
      void brand.renew(id, async () => await readBrand(origin));
    }
  }, [id, live, origin, store]);
};
