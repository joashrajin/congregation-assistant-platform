export function mutation<T extends (...args: never[]) => unknown>(_opts: unknown, handler: T): T {
  return handler;
}

export function query<T extends (...args: never[]) => unknown>(_opts: unknown, handler: T): T {
  return handler;
}

export class HttpError extends Error {
  status: number;
  code: string;
  field?: string;

  constructor(status: number, code: string, message: string, field?: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
    this.field = field;
  }
}

export function home_url(path = ""): string {
  return `https://example.test${path}`;
}
