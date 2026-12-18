const storage = new Map<string, string>();
export default {
  getItem: async (key: string) => storage.get(key) ?? null,
  setItem: async (key: string, value: string) => { storage.set(key, value); },
  removeItem: async (key: string) => { storage.delete(key); },
  clear: async () => { storage.clear(); },
  getAllKeys: async () => [...storage.keys()],
  multiRemove: async (keys: readonly string[]) => { for (const key of keys) storage.delete(key); },
};
