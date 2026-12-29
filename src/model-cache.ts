/**
 * Storage for downloaded model files: Cache Storage, or IndexedDB when the browser refuses
 * an entry that large (some browsers and private windows cap it at around 200 MB).
 */
import { createStore, del, get, set, type UseStore } from 'idb-keyval';

const CACHE = 'doccloak-models';
export const MODEL_DATABASE = 'chat-juizes-models';

let store: UseStore | undefined;
const database = () => (store ??= createStore(MODEL_DATABASE, 'files'));
const open = () => caches.open(CACHE);

export const modelCache = {
  async match(url: string): Promise<Blob | undefined> {
    const cached = await (await open()).match(url);
    return cached ? cached.blob() : get<Blob>(url, database());
  },
  async put(url: string, blob: Blob): Promise<boolean> {
    try {
      await (await open()).put(url, new Response(blob));
      return true;
    } catch {
      try {
        await set(url, blob, database());
        return true;
      } catch {
        return false;
      }
    }
  },
  async delete(url: string): Promise<void> {
    await (await open()).delete(url);
    await del(url, database());
  },
};

export const isCached = async (url: string): Promise<boolean> => (await modelCache.match(url)) !== undefined;
