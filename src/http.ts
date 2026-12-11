import { X509Certificate } from "node:crypto";
import https from "node:https";
import { Readable } from "node:stream";
import tls from "node:tls";
import { USER_AGENT, API_TIMEOUT_MS } from "./config.js";

/** Keeps the HTTP status so callers can tell a 404 from other failures. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly url: string,
    message: string
  ) {
    super(message);
  }
}

function statusMessage(status: number, url: string): string {
  const host = new URL(url).host;
  switch (status) {
    case 401:
    case 403:
      return `${host} refused the request (HTTP ${status}). The source may require an API key or block this kind of access.`;
    case 404:
      return `${host} has nothing at that address (HTTP 404). Check the asset ID; research_assets returns valid IDs.`;
    case 429:
      return `${host} is rate limiting requests (HTTP 429). Wait a minute and try again.`;
    default:
      return `${host} returned HTTP ${status}.`;
  }
}

/** Verified intermediate certificates per host, for servers that do not send their own. */
const intermediates = new Map<string, string[]>();

/**
 * Some servers (mocap.cs.cmu.edu) send their certificate without the intermediates that link it to a
 * trusted root. Browsers and curl fetch the missing links from the address each certificate names;
 * Node does not. This does the same, and accepts a fetched certificate only when its signature chain
 * ends at a root Node already trusts. Certificate checking is never switched off for the real request.
 */
async function missingIntermediates(url: URL): Promise<string[]> {
  const known = intermediates.get(url.host);
  if (known) return known;
  // Read the server's certificate only; nothing is sent or read on this unverified connection
  const leaf = await new Promise<X509Certificate>((resolve, reject) => {
    const socket = tls.connect({ host: url.hostname, port: Number(url.port) || 443, servername: url.hostname, rejectUnauthorized: false }, () => {
      const certificate = socket.getPeerX509Certificate();
      socket.destroy();
      if (certificate) resolve(certificate);
      else reject(new Error(`${url.host} presented no certificate.`));
    });
    socket.setTimeout(API_TIMEOUT_MS, () => socket.destroy(new Error(`${url.host} did not respond in time.`)));
    socket.on("error", reject);
  });
  const roots = tls.rootCertificates.map(pem => new X509Certificate(pem));
  const chain: string[] = [];
  let current = leaf;
  for (let hop = 0; hop < 4; hop += 1) {
    if (roots.some(root => current.checkIssued(root) && current.verify(root.publicKey))) {
      intermediates.set(url.host, chain);
      return chain;
    }
    const issuerUrl = current.infoAccess?.match(/CA Issuers - URI:(http:\/\/\S+)/)?.[1];
    if (!issuerUrl) break;
    const response = await fetch(issuerUrl, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(API_TIMEOUT_MS) });
    if (!response.ok) break;
    const issuer = new X509Certificate(Buffer.from(await response.arrayBuffer()));
    const now = Date.now();
    const valid = issuer.ca && Date.parse(issuer.validFrom) <= now && Date.parse(issuer.validTo) >= now;
    if (!valid || !current.checkIssued(issuer) || !current.verify(issuer.publicKey)) break;
    chain.push(issuer.toString());
    current = issuer;
  }
  throw new Error(`${url.host}'s certificate cannot be linked to a trusted root, so the request was not sent.`);
}

/** One request through node:https with extra, already verified, intermediates. Redirects are not followed. */
function requestWithIntermediates(url: URL, extra: string[], method: string, headers: Record<string, string>, signal: AbortSignal): Promise<Response> {
  return new Promise((resolve, reject) => {
    const request = https.request(url, { method, headers, signal, ca: [...tls.rootCertificates, ...extra] }, incoming => {
      const responseHeaders = new Headers();
      for (const [name, value] of Object.entries(incoming.headers)) {
        if (value !== undefined) responseHeaders.set(name, Array.isArray(value) ? value.join(", ") : value);
      }
      const status = incoming.statusCode ?? 502;
      const empty = method === "HEAD" || status === 204 || status === 304;
      if (empty) incoming.resume();
      resolve(new Response(empty ? null : (Readable.toWeb(incoming) as unknown as BodyInit), { status, headers: responseHeaders }));
    });
    request.on("error", reject);
    request.end();
  });
}

export async function httpGet(
  url: string,
  options: { signal?: AbortSignal; timeoutMs?: number; accept?: string; headers?: Record<string, string>; method?: string } = {}
): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? API_TIMEOUT_MS;
  const signals = [AbortSignal.timeout(timeoutMs)];
  if (options.signal) signals.push(options.signal);
  const method = options.method ?? "GET";
  const headers = { "User-Agent": USER_AGENT, Accept: options.accept ?? "*/*", ...options.headers };
  const signal = AbortSignal.any(signals);
  let response: Response;
  try {
    try {
      response = await fetch(url, { method, headers, signal });
    } catch (error) {
      const code = (error as { cause?: { code?: string } }).cause?.code;
      if (code !== "UNABLE_TO_VERIFY_LEAF_SIGNATURE" || !url.startsWith("https://")) throw error;
      const target = new URL(url);
      response = await requestWithIntermediates(target, await missingIntermediates(target), method, headers, signal);
    }
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw new Error(`${new URL(url).host} did not respond within ${Math.round(timeoutMs / 1000)} seconds. Try again later.`);
    }
    throw error;
  }
  if (!response.ok) throw new HttpError(response.status, url, statusMessage(response.status, url));
  return response;
}

export async function fetchJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const response = await httpGet(url, { signal, accept: "application/json" });
  return (await response.json()) as T;
}
