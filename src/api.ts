export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public data: any) { super(message); }
}

interface Options { method?: string; body?: unknown; form?: FormData; headers?: Record<string, string> }

async function request(path: string, o: Options = {}): Promise<Response> {
  const headers: Record<string, string> = { 'x-dahleh-sign': '1', ...o.headers };
  let body: BodyInit | undefined;
  if (o.form) body = o.form;
  else if (o.body !== undefined) { body = JSON.stringify(o.body); headers['content-type'] = 'application/json'; }
  let res: Response;
  try {
    res = await fetch(`/api${path}`, { method: o.method ?? (body ? 'POST' : 'GET'), headers, body, credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, 'network', 'Network error', null);
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && data.error === 'unauthorized') window.dispatchEvent(new Event('dahleh-sign:unauthorized'));
    throw new ApiError(res.status, data.error ?? 'error', data.message ?? data.error ?? `HTTP ${res.status}`, data);
  }
  return res;
}

export const api = {
  get: <T = any>(path: string, headers?: Record<string, string>) => request(path, { headers }).then((r) => r.json() as Promise<T>),
  post: <T = any>(path: string, body: unknown = {}, headers?: Record<string, string>) => request(path, { method: 'POST', body, headers }).then((r) => r.json() as Promise<T>),
  put: <T = any>(path: string, body: unknown) => request(path, { method: 'PUT', body }).then((r) => r.json() as Promise<T>),
  del: <T = any>(path: string) => request(path, { method: 'DELETE' }).then((r) => r.json() as Promise<T>),
  upload: <T = any>(path: string, form: FormData) => request(path, { method: 'POST', form }).then((r) => r.json() as Promise<T>),
  bytes: (path: string, headers?: Record<string, string>) => request(path, { headers }).then((r) => r.arrayBuffer()),
};

/** Maps an API failure to a translated message, falling back to the server's own wording. */
export function errorText(e: unknown, t: (k: string) => string): string {
  if (e instanceof ApiError) {
    const key = `err.api.${e.code}`;
    const translated = t(key);
    if (translated !== key) return translated;
    return e.message || t('err.generic');
  }
  return t('err.generic');
}
