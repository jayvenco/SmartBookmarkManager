// Smart lists = saved searches, stored per user on the server (`/ui/smart-lists`).
import { api } from "./api.js";
import { emit } from "./state.js";

export const smart = { lists: [] };

export async function loadSmart() {
  try { smart.lists = (await api("GET", "/smart-lists")).lists; } catch (_) { smart.lists = []; }
}

export async function saveSmart(lists) {
  smart.lists = (await api("PUT", "/smart-lists", { lists })).lists;
  emit("view");
}

export const newSmartId = () => "s" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
export const smartById = (id) => smart.lists.find((l) => l.id === id) || null;
