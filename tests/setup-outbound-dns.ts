import { lookup, resolve4, resolve6 } from "node:dns/promises";
import { setOutboundDnsResolver } from "../sp/lib/outbound-http";

export async function resolveNodeDnsRecords(hostname: string): Promise<string[]> {
  const ips: string[] = [];
  const seen = new Set<string>();
  const addIp = (ip: string): void => {
    const clean = ip.trim();
    if (clean !== "" && !seen.has(clean)) {
      seen.add(clean);
      ips.push(clean);
    }
  };

  const [v4Result, v6Result, lookupResult] = await Promise.allSettled([
    resolve4(hostname),
    resolve6(hostname),
    lookup(hostname, { all: true, verbatim: true }),
  ]);

  if (v4Result.status === "fulfilled") {
    for (const ip of v4Result.value) {
      addIp(ip);
    }
  }
  if (v6Result.status === "fulfilled") {
    for (const ip of v6Result.value) {
      addIp(ip);
    }
  }
  if (lookupResult.status === "fulfilled") {
    for (const entry of lookupResult.value) {
      addIp(entry.address);
    }
  }

  return ips;
}

setOutboundDnsResolver(resolveNodeDnsRecords);
