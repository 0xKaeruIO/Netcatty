import { netcattyBridge } from "./netcattyBridge";
import type { OrgCatalog } from "../../domain/orgCenter";

export async function fetchOrgCenterHealth(
  url: string,
  skipTlsVerify?: boolean,
): Promise<{ ok: boolean; name: string; version: number }> {
  const bridge = netcattyBridge.get();
  if (!bridge?.orgCenterHealth) {
    throw new Error("Organization center bridge unavailable");
  }
  return bridge.orgCenterHealth(url, skipTlsVerify);
}

export async function fetchOrgCenterCatalog(
  url: string,
  apiKey: string,
  skipTlsVerify?: boolean,
): Promise<OrgCatalog> {
  const bridge = netcattyBridge.get();
  if (!bridge?.orgCenterFetchCatalog) {
    throw new Error("Organization center bridge unavailable");
  }
  return bridge.orgCenterFetchCatalog(url, apiKey, skipTlsVerify) as Promise<OrgCatalog>;
}

/** Creates a host on the organization center. Requires a read-write API key. */
export async function createOrgCenterHost(
  url: string,
  apiKey: string,
  host: Record<string, unknown>,
  skipTlsVerify?: boolean,
): Promise<{ id: string; label?: string }> {
  const bridge = netcattyBridge.get();
  if (!bridge?.orgCenterCreateHost) {
    throw new Error("Organization center bridge unavailable");
  }
  const result = await bridge.orgCenterCreateHost(url, apiKey, host, skipTlsVerify);
  return result.host;
}

/** Updates an existing center host. Requires a read-write API key. */
export async function updateOrgCenterHost(
  url: string,
  apiKey: string,
  hostId: string,
  host: Record<string, unknown>,
  skipTlsVerify?: boolean,
): Promise<{ id: string; label?: string }> {
  const bridge = netcattyBridge.get();
  if (!bridge?.orgCenterUpdateHost) {
    throw new Error("Organization center bridge unavailable");
  }
  const result = await bridge.orgCenterUpdateHost(url, apiKey, hostId, host, skipTlsVerify);
  return result.host;
}
