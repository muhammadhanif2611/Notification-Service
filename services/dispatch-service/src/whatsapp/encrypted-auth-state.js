import { mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { proto, initAuthCreds, BufferJSON } from '@whiskeysockets/baileys';
import { encryptCompact, decryptCompact } from '@notification-gateway/shared';

const fileQueues = new Map();

function withFileLock(filePath, fn) {
  const prev = fileQueues.get(filePath) || Promise.resolve();
  const next = prev.then(fn, fn);
  fileQueues.set(filePath, next.catch(() => {}));
  return next;
}

function fixFileName(file) {
  return file?.replace(/\//g, '__')?.replace(/:/g, '-');
}

/**
 * Reads and decrypts a single WhatsApp session JSON file (supports both `enc:` encrypted and legacy plaintext JSON).
 * @param {string} filePath
 * @returns {Promise<any|null>}
 */
export async function readEncryptedSessionFile(filePath) {
  try {
    const raw = await readFile(filePath, { encoding: 'utf8' });
    const plaintext = decryptCompact(raw.trim());
    return JSON.parse(plaintext, BufferJSON.reviver);
  } catch {
    return null;
  }
}

/**
 * Encrypted drop-in replacement for Baileys' `useMultiFileAuthState`.
 * Encrypts all session credential and signal key files at rest using AES-256-GCM (`enc:...`)
 * with strict file permissions (`0o600`), while transparently reading legacy plaintext files.
 * @param {string} folder
 */
export async function useEncryptedMultiFileAuthState(folder) {
  const writeData = (data, file) => {
    const filePath = join(folder, fixFileName(file));
    return withFileLock(filePath, async () => {
      const serialized = JSON.stringify(data, BufferJSON.replacer);
      const encrypted = encryptCompact(serialized);
      await writeFile(filePath, encrypted, { encoding: 'utf8', mode: 0o600 });
    });
  };

  const readData = (file) => {
    const filePath = join(folder, fixFileName(file));
    return withFileLock(filePath, () => readEncryptedSessionFile(filePath));
  };

  const removeData = (file) => {
    const filePath = join(folder, fixFileName(file));
    return withFileLock(filePath, async () => {
      try {
        await unlink(filePath);
      } catch {
        // Ignore missing file on unlink.
      }
    });
  };

  const folderInfo = await stat(folder).catch(() => null);
  if (folderInfo) {
    if (!folderInfo.isDirectory()) {
      throw new Error(`Found something that is not a directory at ${folder}`);
    }
  } else {
    await mkdir(folder, { recursive: true, mode: 0o700 });
  }

  const creds = (await readData('creds.json')) || initAuthCreds();

  return {
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const data = {};
          await Promise.all(
            ids.map(async (id) => {
              let value = await readData(`${type}-${id}.json`);
              if (type === 'app-state-sync-key' && value) {
                value = proto.Message.AppStateSyncKeyData.fromObject(value);
              }
              data[id] = value;
            })
          );
          return data;
        },
        set: async (data) => {
          const tasks = [];
          for (const category in data) {
            for (const id in data[category]) {
              const value = data[category][id];
              const file = `${category}-${id}.json`;
              tasks.push(value ? writeData(value, file) : removeData(file));
            }
          }
          await Promise.all(tasks);
        },
      },
    },
    saveCreds: async () => writeData(creds, 'creds.json'),
  };
}
