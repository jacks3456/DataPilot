import { createStore, entries, set, del, clear } from "idb-keyval";
import type { Dataset } from "./files";
import type { Answer } from "./model";
export type Turn = {
  q: string;
  ai?: boolean;
  a?: Answer;
  error?: string;
  demo?: string;
};
export type Chat = {
  id: string;
  title: string;
  sid?: string;
  turns: Turn[];
  updated: number;
  file?: Dataset;
};
let db: ReturnType<typeof createStore> | undefined;
const store = () => (db ??= createStore("datapilot-v1", "conversations"));
export async function restore() {
  const data = await entries<string, Chat>(store());
  return data.map(([, c]) => c).sort((a, b) => b.updated - a.updated);
}
export const save = (c: Chat) => set(c.id, c, store());
export const remove = (id: string) => del(id, store());
export const erase = () => clear(store());
