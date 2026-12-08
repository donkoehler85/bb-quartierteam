/** Kürzt IP-Adressen für Protokolle (Datensparsamkeit): IPv4 → a.b.c.0, IPv6 → erste 3 Gruppen. */
export function truncateIp(ip: string | undefined): string | null {
  if (!ip) return null;
  const mapped = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(mapped)) {
    const p = mapped.split('.');
    return `${p[0]}.${p[1]}.${p[2]}.0`;
  }
  if (ip.includes(':')) {
    const head = ip.split(':').slice(0, 3).map((g) => g || '0');
    return `${head.join(':')}::`;
  }
  return null;
}
