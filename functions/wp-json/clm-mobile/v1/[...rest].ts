interface WorkerContext {
  params?: Record<string, string>;
  env?: Record<string, string | undefined>;
}

const FORWARDED_REQUEST_HEADERS = [
  "authorization",
  "content-type",
  "accept",
  "x-clm-device-id",
  "x-clm-timestamp",
  "x-clm-nonce",
  "x-clm-signature",
  "cookie",
  "origin",
  "referer",
  "sec-fetch-site",
  "sec-fetch-mode",
  "user-agent",
];

const FORWARDED_RESPONSE_HEADERS = [
  "content-type",
  "cache-control",
  "x-content-type-options",
  "referrer-policy",
  "allow",
];

export default async function handle(
  request: Request,
  context: WorkerContext,
): Promise<Response> {
  const incomingUrl = new URL(request.url);
  const prefix = "/wp-json/clm-mobile/v1";
  const suffix = incomingUrl.pathname.startsWith(prefix)
    ? incomingUrl.pathname.slice(prefix.length)
    : `/${context.params?.splat ?? ""}`;
  const rawBase = context.env?.SPACE_URL;
  const baseOrigin =
    typeof rawBase === "string" && rawBase.startsWith("http")
      ? new URL(rawBase).origin
      : incomingUrl.origin;
  const targetUrl = new URL(`/clm-mobile/v1${suffix}${incomingUrl.search}`, baseOrigin);

  const headers = new Headers();
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value !== null) {
      headers.set(name, value);
    }
  }

  const method = request.method.toUpperCase();
  const init: RequestInit = {
    method,
    headers,
    redirect: "manual",
  };
  if (method !== "GET" && method !== "HEAD") {
    init.body = await request.arrayBuffer();
  }

  const upstream = await fetch(targetUrl.toString(), init);
  const outHeaders = new Headers();
  for (const name of FORWARDED_RESPONSE_HEADERS) {
    const value = upstream.headers.get(name);
    if (value !== null) {
      outHeaders.set(name, value);
    }
  }

  return new Response(upstream.body, {
    status: upstream.status,
    headers: outHeaders,
  });
}
