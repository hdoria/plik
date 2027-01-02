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

/** Separate Keystore alias and namespace. Synchronous replacement also orders edits against logout. */
export function protectedForms(id: string) {
  const name = 'form-drafts.' + id.replace(/[^A-Za-z0-9._-]/g, '_');
  const options = { ...OPTIONS, keychainService: 'sh.tucano.android.form-drafts' };
  return {
    read: () => SecureStore.getItem(name, options),
    write: (text: string) => SecureStore.setItem(name, text, options),
  };
}

export function forgetForms(id: string): void {
  try {
    const vault = protectedForms(id);
    if (vault.read()) vault.write('');
  } catch {
    // The session key may already be unavailable. Never fall back to plain preferences.
  }
}
