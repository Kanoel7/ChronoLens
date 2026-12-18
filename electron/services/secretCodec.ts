import { safeStorage } from 'electron';
import type { SecretCodec } from '../db/database';

const PREFIX = 'enc:v1:';

/**
 * Encrypts OAuth tokens and API keys with the OS key store (DPAPI on Windows), so a copied
 * database or backup file does not expose them. Returns null when the OS offers no encryption.
 */
export function createSecretCodec(): SecretCodec | null {
  if (!safeStorage.isEncryptionAvailable()) return null;
  return {
    encode: (plain) => PREFIX + safeStorage.encryptString(plain).toString('base64'),
    decode: (stored) => {
      try {
        return safeStorage.decryptString(Buffer.from(stored.slice(PREFIX.length), 'base64'));
      } catch {
        // Encrypted under another Windows account or profile: the user has to sign in again
        return null;
      }
    },
    isEncoded: (stored) => stored.startsWith(PREFIX),
  };
}
