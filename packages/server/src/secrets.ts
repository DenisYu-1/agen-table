/** Where passwords are kept. Replaceable through the `secrets` option of `createHandler`. */
export interface SecretStore {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

/**
 * The OS keychain, each secret an entry of `service`. Nothing is loaded or reached before the first use;
 * where there is no keychain, every call throws.
 */
export function keychainSecrets(service: string): SecretStore {
  const entry = async (key: string) => {
    const { AsyncEntry } = await import('@napi-rs/keyring');
    // On Linux, left to itself, it falls back to the kernel's keyring, which a reboot empties.
    return new AsyncEntry(service, key, { linux: { store: 'secret-service' } });
  };
  return {
    // The bytes, not `getPassword`: this one throws for a keychain that cannot be read.
    get: async (key) => {
      const secret = await (await entry(key)).getSecret();
      return secret ? Buffer.from(secret).toString() : undefined;
    },
    set: async (key, value) => (await entry(key)).setSecret(Buffer.from(value)),
    delete: async (key) => void (await (await entry(key)).deleteCredential()),
  };
}

/** Keeps secrets in this process only; nothing reaches the disk or the OS keychain. */
export function memorySecrets(): SecretStore {
  const values = new Map<string, string>();
  return {
    get: async (key) => values.get(key),
    set: async (key, value) => void values.set(key, value),
    delete: async (key) => void values.delete(key),
  };
}
