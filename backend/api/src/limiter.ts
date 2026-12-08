/** Einfacher Fenster-Zähler im Arbeitsspeicher (ein Server). Für mehrere Instanzen: gemeinsame Ablage nötig (O8). */
export function createWindowLimiter(max: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  return {
    /** true = erlaubt (und gezählt), false = Limit erreicht. */
    hit(key: string, now = Date.now()): boolean {
      const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
      if (recent.length >= max) {
        hits.set(key, recent);
        return false;
      }
      recent.push(now);
      hits.set(key, recent);
      return true;
    },
    /** Alte Einträge entfernen (regelmäßig aufrufen, sonst wächst der Speicher). */
    sweep(now = Date.now()): void {
      for (const [k, arr] of hits) {
        const recent = arr.filter((t) => now - t < windowMs);
        if (recent.length === 0) hits.delete(k);
        else hits.set(k, recent);
      }
    },
    size(): number {
      return hits.size;
    },
  };
}
