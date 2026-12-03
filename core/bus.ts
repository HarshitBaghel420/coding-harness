import type { BusEvent } from "./types.ts";

export type BusListener = (event: BusEvent) => void;

export class EventBus {
  private listeners = new Map<string, Set<BusListener>>();

  subscribe(sessionId: string, listener: BusListener): () => void {
    let set = this.listeners.get(sessionId);
    if (!set) {
      set = new Set<BusListener>();
      this.listeners.set(sessionId, set);
    }
    set.add(listener);
    return () => {
      const current = this.listeners.get(sessionId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        this.listeners.delete(sessionId);
      }
    };
  }

  emit(sessionId: string, type: BusEvent["type"], payload: Record<string, unknown>): void {
    const event: BusEvent = {
      type,
      sessionId,
      payload,
      timestamp: Date.now(),
    };
    const set = this.listeners.get(sessionId);
    if (!set) return;
    for (const listener of set) {
      try {
        listener(event);
      } catch {
        // Ignore subscriber errors so one closed SSE connection cannot halt the engine.
      }
    }
  }
}
