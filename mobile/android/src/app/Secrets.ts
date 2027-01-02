import { randomUUID } from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';

/**
 * The servers' tokens, as the iPhone's Keychain keeps them: sealed with a key that lives in this
 * device's Android Keystore and never leaves it, so a backup or another phone can't open them.
 * (expo-secure-store: on Android, a Keystore key; on iOS, the Keychain, this device only. Its
 * preferences are left out of backups by the app's rules, plugins/withTucanoAndroid.js.)
 */
export const Secrets = {
  set(id: string, token: string): void {
    SecureStore.setItem(key(id), token, OPTIONS);
  },

  get(id: string): string | null {
    try {
      return SecureStore.getItem(key(id), OPTIONS);
    } catch {
      return null;
    }
  },

  isMissing(id: string): boolean {
    try {
      return SecureStore.getItem(key(id), OPTIONS) === null;
    } catch {
      return false;
    }
  },

  delete(id: string): Promise<void> {
    return SecureStore.deleteItemAsync(key(id), OPTIONS).catch(() => {});
  },
};

const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainService: 'sh.tucano.android.server-token',
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

/** SecureStore's keys are [A-Za-z0-9._-]: a server's id (a UUID) already is. */
function key(id: string): string {
  return 'server-token.' + id.replace(/[^A-Za-z0-9._-]/g, '_');
}

// If even the marker cannot be written, don't reuse a key while its removal is pending.
const retiring = new Set<string>();

/** Only a random generation goes in the document directory. All form content stays in SecureStore. */
export function protectedForms(id: string) {
  const base = 'form-drafts.' + id.replace(/[^A-Za-z0-9._-]/g, '_');
  const options = { ...OPTIONS, keychainService: 'sh.tucano.android.form-drafts' };
  const folder = new Directory(Paths.document, 'tucano-form-generations');
  const marker = new File(folder, base);
  const key = () => {
    if (!marker.exists) return base;
    const generation = marker.textSync();
    if (!/^[a-f0-9-]{36}$/i.test(generation)) throw new Error('Invalid form generation');
    return base + '.' + generation;
  };
  return {
    read: () => {
      const name = key();
      return retiring.has(name) ? null : SecureStore.getItem(name, options);
    },
    write: (text: string) => {
      const name = key();
      if (retiring.has(name)) throw new Error('Retired form generation');
      SecureStore.setItem(name, text, options);
    },
    invalidate: () => {
      let name: string;
      try { name = key(); } catch { return; }
      if (retiring.has(name)) return;
      retiring.add(name);
      try {
        // Switch synchronously before deleting. A later save, even after restart, uses a different key.
        if (!folder.exists) folder.create({ intermediates: true, idempotent: true });
        const generation = randomUUID();
        const temp = new File(folder, 'tmp-' + generation);
        temp.writeSync(generation);
        temp.moveSync(marker, { overwrite: true });
      } catch { /* Deletion can still work when the document directory cannot be written. */ }
      void SecureStore.deleteItemAsync(name, options).then(() => retiring.delete(name)).catch(() => {});
    },
  };
}

export function forgetForms(id: string): void {
  const vault = protectedForms(id);
  try {
    if (vault.read()) vault.write('');
  } catch {
    vault.invalidate();
  }
}
