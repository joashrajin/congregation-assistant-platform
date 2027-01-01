export interface SmokeCheck {
  path: string;
  status: number | null;
  expected: string;
  ok: boolean;
  detail: string;
}

export interface SmokeLiveOptions {
  baseUrl: string;
  expectPrivateRoot?: boolean;
  allowHttpLocalhost?: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface SmokeLiveReport {
  ok: boolean;
  baseUrl: string;
  checks: SmokeCheck[];
}

export function validateBaseUrl(rawBaseUrl: string, allowHttpLocalhost?: boolean): string;

export function runLiveSmoke(options: SmokeLiveOptions): Promise<SmokeLiveReport>;

export function formatSmokeTable(report: SmokeLiveReport): string;
