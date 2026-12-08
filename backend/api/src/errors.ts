// Fehler im Format RFC 9457 (application/problem+json) mit stabilem "code"-Feld (V2-Dokument D.5).

export class AppError extends Error {
  status: number;
  code: string;
  extra: Record<string, unknown>;

  constructor(status: number, code: string, title: string, extra: Record<string, unknown> = {}) {
    super(title);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

/** 404 gilt für "nicht vorhanden" UND "außerhalb der Berechtigung" (verrät keine Objekte). */
export const notFound = () => new AppError(404, 'not_found', 'Nicht gefunden');
export const forbidden = () => new AppError(403, 'forbidden', 'Keine Berechtigung für diese Aktion');
export const unauthenticated = () => new AppError(401, 'unauthenticated', 'Nicht angemeldet');
export const businessRule = (message: string) => new AppError(422, 'business_rule', message);

export function toProblem(err: AppError) {
  return { type: 'about:blank', title: err.message, status: err.status, code: err.code, ...err.extra };
}
