import { sanitizeHost } from "./host";
import type { GroupConfig, Host, SSHKey } from "./models";

/** API key permission issued by the organization center. */
export type OrgCenterPermission = "read" | "readwrite";

export interface OrgCenterConnection {
  id: string;
  url: string;
  apiKey: string;
  name: string;
  remoteCenterId?: string;
  /** Permission reported by the center for this API key. */
  permission?: OrgCenterPermission;
  lastSyncedAt?: number;
  lastError?: string;
  skipTlsVerify?: boolean;
}

export interface OrgCatalogHost {
  id: string;
  label: string;
  hostname: string;
  port: number;
  username: string;
  group: string;
  tags: string[];
  os: Host["os"];
  protocol: "ssh" | "telnet";
  deviceType?: Host["deviceType"];
  notes: string;
  password?: string;
  privateKey?: string;
  passphrase?: string;
  startupCommand?: string;
  startupCommandRunMode?: Host["startupCommandRunMode"];
  startupCommandRules?: Host["startupCommandRules"];
  updatedAt: number;
}

export interface OrgCatalog {
  version: 1;
  center: { id: string; name: string };
  /** Present on new centers; older servers omit it and are treated as read-only. */
  permission?: OrgCenterPermission;
  generatedAt: number;
  groups?: string[];
  hosts: OrgCatalogHost[];
}

/** Host payload accepted by `POST /api/v1/hosts` on the organization center. */
export interface OrgCenterHostInput {
  label: string;
  hostname: string;
  port: number;
  username: string;
  group: string;
  tags: string[];
  os: "linux" | "windows" | "macos";
  protocol: "ssh" | "telnet";
  deviceType?: "general" | "network";
  notes?: string;
  password?: string;
  privateKey?: string;
  passphrase?: string;
  startupCommand?: string;
  startupCommandRunMode?: Host["startupCommandRunMode"];
  startupCommandRules?: Host["startupCommandRules"];
}

export const normalizeOrgCenterPermission = (value: unknown): OrgCenterPermission => {
  const normalized = String(value ?? "").trim().toLowerCase();
  return normalized === "readwrite" || normalized === "read-write" || normalized === "rw" || normalized === "write"
    ? "readwrite"
    : "read";
};

export const orgCenterCanWrite = (permission: unknown): boolean =>
  normalizeOrgCenterPermission(permission) === "readwrite";

const catalogRelativeGroup = (group: string | undefined, centerName: string): string => {
  const normalized = String(group ?? "").trim().replace(/^\/+|\/+$/g, "");
  const root = String(centerName ?? "").trim();
  if (!normalized || !root) return normalized;
  if (normalized === root) return "";
  return normalized.startsWith(`${root}/`) ? normalized.slice(root.length + 1) : normalized;
};

/**
 * Converts a local vault host into the payload expected by the center.
 * Secrets are only included when the vault actually stores them.
 */
export const orgCenterHostInputFromHost = (
  host: Host,
  keys: SSHKey[],
  center: Pick<OrgCenterConnection, "name">,
): OrgCenterHostInput => {
  const key = host.identityFileId
    ? keys.find((item) => item.id === host.identityFileId)
    : undefined;
  const password = host.savePassword === false ? undefined : host.password?.trim();
  const privateKey = key?.privateKey?.trim();
  const passphrase = key?.passphrase?.trim();
  const notes = host.notes?.trim();
  const port = host.port && host.port > 0 ? host.port : 22;
  const protocol = host.protocol === "telnet" ? "telnet" : "ssh";
  const deviceType = host.deviceType === "network" ? "network" : undefined;
  const rules = Array.isArray(host.startupCommandRules)
    ? host.startupCommandRules
      .filter((rule): rule is { expect: string; send: string } => Boolean(rule))
      .map((rule) => ({ expect: String(rule.expect ?? ""), send: String(rule.send ?? "") }))
    : undefined;

  return {
    label: host.label?.trim() || host.hostname?.trim() || "host",
    hostname: host.hostname?.trim() ?? "",
    port,
    username: host.username?.trim() ?? "",
    group: catalogRelativeGroup(host.group, orgCenterRootGroup(center)),
    tags: Array.isArray(host.tags) ? [...host.tags] : [],
    os: host.os === "windows" || host.os === "macos" ? host.os : "linux",
    protocol,
    deviceType,
    notes: notes || undefined,
    password: password || undefined,
    privateKey: privateKey || undefined,
    passphrase: passphrase || undefined,
    startupCommand: host.startupCommand?.trim() || undefined,
    startupCommandRunMode: host.startupCommandRunMode,
    startupCommandRules: rules && rules.length > 0 ? rules : undefined,
  };
};

/**
 * Full client host snapshot sent to the center. Keeping the whole object lets
 * the center store fields it does not model yet, without changing the client
 * data model. Server-managed and local-only fields are stripped.
 */
export const orgCenterHostSnapshotFromHost = (
  host: Host,
  keys: SSHKey[],
  center: Pick<OrgCenterConnection, "name">,
): Record<string, unknown> => {
  const input = orgCenterHostInputFromHost(host, keys, center);
  const snapshot: Record<string, unknown> = { ...host, ...input };
  delete snapshot.id;
  delete snapshot.orgCenterId;
  delete snapshot.savePassword;
  snapshot.password = input.password;
  snapshot.privateKey = input.privateKey;
  snapshot.passphrase = input.passphrase;
  return snapshot;
};

/** Extracts the center-side host id from a catalog host id (`org:<ns>:<id>`). */
export const orgCenterRemoteHostId = (
  host: Pick<Host, "id" | "orgCenterId">,
  center: Pick<OrgCenterConnection, "id" | "remoteCenterId">,
): string | null => {
  const id = String(host.id || "");
  for (const namespace of [center.remoteCenterId, center.id]) {
    if (!namespace) continue;
    const prefix = `org:${namespace}:`;
    if (id.startsWith(prefix)) return id.slice(prefix.length);
  }
  return null;
};

/** Finds the connection that owns a catalog host, including legacy ids. */
export const orgCenterConnectionForHost = (
  host: Pick<Host, "id" | "orgCenterId">,
  centers: OrgCenterConnection[],
): OrgCenterConnection | undefined => (
  centers.find((center) => center.id === host.orgCenterId)
  ?? centers.find((center) => orgCenterRemoteHostId(host, center) !== null)
);

export const orgHostId = (centerId: string, catalogHostId: string): string =>
  `org:${centerId}:${catalogHostId}`;

export const orgKeyId = (centerId: string, catalogHostId: string): string =>
  `orgkey:${centerId}:${catalogHostId}`;

export const catalogIdNamespace = (
  center: Pick<OrgCenterConnection, "id" | "remoteCenterId">,
  catalog?: Pick<OrgCatalog, "center">,
): string => catalog?.center?.id || center.remoteCenterId || center.id;

export const normalizeOrgCenterUrl = (raw: string): string => raw.trim().replace(/\/+$/, "");

export const isOrgCenterHost = (host: Host, centerId: string): boolean =>
  host.orgCenterId === centerId || (host.id?.startsWith(`org:${centerId}:`) ?? false);

export const isAnyOrgCenterHost = (host: Pick<Host, "id" | "orgCenterId"> | null | undefined): boolean => {
  if (!host) return false;
  return Boolean(host.orgCenterId) || (host.id?.startsWith("org:") ?? false);
};

export const isOrgCenterKey = (key: SSHKey, centerId: string): boolean =>
  Boolean(centerId) && (key.id?.startsWith(`orgkey:${centerId}:`) ?? false);

export const orgCenterRootGroup = (center: Pick<OrgCenterConnection, "name">): string =>
  center.name.trim() || "Org";

export const isPathInOrgCenterGroup = (
  path: string | null | undefined,
  root: string,
): boolean => {
  const normalized = String(path || "").trim();
  const base = root.trim();
  if (!normalized || !base) return false;
  return normalized === base || normalized.startsWith(`${base}/`);
};

export const isOrgCenterGroup = (
  path: string | null | undefined,
  centers: Array<Pick<OrgCenterConnection, "name">>,
): boolean => centers.some((center) => isPathInOrgCenterGroup(path, orgCenterRootGroup(center)));

export const isOrgCenterRootGroup = (
  path: string | null | undefined,
  centers: Array<Pick<OrgCenterConnection, "name">>,
): boolean => {
  const normalized = String(path || "").trim();
  if (!normalized) return false;
  return centers.some((center) => orgCenterRootGroup(center) === normalized);
};

/** Finds the organization center that owns a client-side group path. */
export const orgCenterForGroup = (
  path: string | null | undefined,
  centers: OrgCenterConnection[],
): OrgCenterConnection | undefined => (
  centers.find((center) => isPathInOrgCenterGroup(path, orgCenterRootGroup(center)))
);

/** Read-write keys may create hosts directly inside center folders. */
export const canCreateHostInOrgCenterGroup = (
  path: string | null | undefined,
  centers: OrgCenterConnection[],
): boolean => {
  const center = orgCenterForGroup(path, centers);
  return Boolean(center && orgCenterCanWrite(center.permission));
};

/** Local groups always accept new hosts; org groups need a read-write key. */
export const canCreateHostInGroup = (
  path: string | null | undefined,
  centers: OrgCenterConnection[],
): boolean => !isOrgCenterGroup(path, centers) || canCreateHostInOrgCenterGroup(path, centers);

export const owningOrgCenterRoot = (
  path: string | null | undefined,
  centers: Array<Pick<OrgCenterConnection, "name">>,
): string | null => {
  const normalized = String(path || "").trim();
  if (!normalized) return null;
  const match = centers.find((center) => isPathInOrgCenterGroup(normalized, orgCenterRootGroup(center)));
  return match ? orgCenterRootGroup(match) : null;
};

export type OrgCenterGroupMoveBlockReason = "org-root-locked" | "org-group-unparent";

export const orgCenterGroupMoveBlockReason = (
  sourcePath: string,
  nextPath: string,
  centers: Array<Pick<OrgCenterConnection, "name">>,
): OrgCenterGroupMoveBlockReason | null => {
  const source = String(sourcePath || "").trim();
  const next = String(nextPath || "").trim();
  if (!source || source === next) return null;
  if (isOrgCenterRootGroup(source, centers)) return "org-root-locked";
  const root = owningOrgCenterRoot(source, centers);
  if (!root) return null;
  if (!isPathInOrgCenterGroup(next, root) || next === root) return "org-group-unparent";
  return null;
};

export type OrgCenterHostMoveBlockReason = "org-host-locked" | "local-into-org-group";

export const orgCenterHostMoveBlockReason = (
  host: Pick<Host, "id" | "orgCenterId" | "group">,
  targetGroup: string | null | undefined,
  centers: Array<Pick<OrgCenterConnection, "name">>,
): OrgCenterHostMoveBlockReason | null => {
  const target = String(targetGroup || "").trim();
  const current = String(host.group || "").trim();
  if (isAnyOrgCenterHost(host) && current !== target) return "org-host-locked";
  if (target && isOrgCenterGroup(target, centers) && !isAnyOrgCenterHost(host)) {
    return "local-into-org-group";
  }
  return null;
};

export const collectOrgCenterGroupRoots = (
  center: Pick<OrgCenterConnection, "id" | "name">,
  hosts: Host[] = [],
): string[] => {
  const roots = new Set<string>();
  const named = orgCenterRootGroup(center);
  if (named) roots.add(named);
  for (const host of hosts) {
    if (!isOrgCenterHost(host, center.id)) continue;
    const root = String(host.group || "").split("/").filter(Boolean)[0];
    if (root) roots.add(root);
  }
  return [...roots];
};

export const removeOrgCenterGroups = (
  customGroups: string[],
  center: Pick<OrgCenterConnection, "id" | "name">,
  hosts: Host[] = [],
): string[] => {
  const roots = collectOrgCenterGroupRoots(center, hosts);
  return customGroups.filter((group) =>
    !roots.some((root) => isPathInOrgCenterGroup(group, root)),
  );
};

export const removeOrgCenterGroupConfigs = (
  groupConfigs: GroupConfig[],
  center: Pick<OrgCenterConnection, "id" | "name">,
  hosts: Host[] = [],
): GroupConfig[] => {
  const roots = collectOrgCenterGroupRoots(center, hosts);
  return groupConfigs.filter((config) =>
    !roots.some((root) => isPathInOrgCenterGroup(config.path, root)),
  );
};

export const ungroupLocalHostsInOrgCenterGroups = (
  hosts: Host[],
  center: Pick<OrgCenterConnection, "id" | "name">,
): Host[] => {
  const roots = collectOrgCenterGroupRoots(center, hosts);
  return hosts.map((host) => {
    if (isOrgCenterHost(host, center.id)) return host;
    if (!roots.some((root) => isPathInOrgCenterGroup(host.group, root))) return host;
    return { ...host, group: undefined };
  });
};

const hasExplicitAgentSettings = (host: Pick<Host, "identityAgent" | "useKeychain" | "addKeysToAgent">): boolean => {
  if (host.identityAgent?.trim() || host.useKeychain === true) return true;
  const addKeys = host.addKeysToAgent?.trim().toLowerCase();
  return Boolean(addKeys && addKeys !== "no");
};

/**
 * Catalog hosts may still have no secrets. Requiring a running system SSH
 * agent made first-click connect fail on Windows when ssh-agent is not started.
 * Keep agent-only auth only when the user configured an explicit agent.
 */
export const normalizeOrgCenterHostAuth = (host: Host): Host => {
  if (!host.orgCenterId || host.useSshAgent !== true || hasExplicitAgentSettings(host)) {
    return host;
  }
  return { ...host, useSshAgent: undefined, authMethod: host.authMethod ?? "auto" };
};

export const detectOrgKeyType = (privateKey: string): SSHKey["type"] => {
  const pk = privateKey.toLowerCase();
  if (pk.includes("rsa")) return "RSA";
  if (pk.includes("ecdsa") || pk.includes("ec ")) return "ECDSA";
  return "ED25519";
};

export const sshKeyFromCatalog = (
  center: OrgCenterConnection,
  catalogHost: OrgCatalogHost,
  namespace: string,
  existing?: SSHKey,
): SSHKey | null => {
  const privateKey = catalogHost.privateKey?.trim();
  if (!privateKey) return null;
  const passphrase = catalogHost.passphrase?.trim();
  return {
    id: orgKeyId(namespace, catalogHost.id),
    label: `${center.name} / ${catalogHost.label}`,
    type: detectOrgKeyType(privateKey),
    privateKey,
    passphrase: passphrase || undefined,
    savePassphrase: Boolean(passphrase),
    source: "imported",
    category: "key",
    created: existing?.created ?? Date.now(),
  };
};

export const catalogGroupPath = (centerName: string, catalogGroup: string): string => {
  const root = centerName.trim() || "Org";
  const nested = catalogGroup.trim().replace(/^\/+|\/+$/g, "");
  return nested ? `${root}/${nested}` : root;
};

export const collectGroupPaths = (path: string): string[] => {
  const parts = path.split("/").map((part) => part.trim()).filter(Boolean);
  const paths: string[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    paths.push(parts.slice(0, i + 1).join("/"));
  }
  return paths;
};

export const hostFromCatalog = (
  center: OrgCenterConnection,
  catalogHost: OrgCatalogHost,
  existing?: Host,
  remoteCenterId?: string,
): Host => {
  const group = catalogGroupPath(center.name, catalogHost.group);
  const catalogFields: Host = {
    id: orgHostId(
      catalogIdNamespace(center, remoteCenterId ? { center: { id: remoteCenterId, name: center.name } } : undefined),
      catalogHost.id,
    ),
    label: catalogHost.label,
    hostname: catalogHost.hostname,
    port: catalogHost.port || 22,
    username: catalogHost.username,
    group,
    tags: Array.isArray(catalogHost.tags) ? catalogHost.tags : [],
    os: catalogHost.os === "windows" || catalogHost.os === "macos" ? catalogHost.os : "linux",
    protocol: catalogHost.protocol === "telnet" ? "telnet" : "ssh",
    deviceType: catalogHost.deviceType === "network" ? "network" : "general",
    notes: catalogHost.notes || undefined,
    orgCenterId: center.id,
  };
  // Keep client-only settings Center does not store (icon, color, hostChain, theme, …).
  const next: Host = existing ? { ...existing, ...catalogFields } : catalogFields;
  applyCatalogCredentials(next, catalogHost, catalogIdNamespace(
    center,
    remoteCenterId ? { center: { id: remoteCenterId, name: center.name } } : undefined,
  ));
  applyCatalogStartup(next, catalogHost);
  applyOrgCatalogExtras(next, catalogHost);
  return sanitizeHost(normalizeOrgCenterHostAuth(next));
};

const applyCatalogCredentials = (host: Host, catalogHost: OrgCatalogHost, namespace: string): void => {
  const password = catalogHost.password?.trim();
  const privateKey = catalogHost.privateKey?.trim();
  if (password) {
    host.password = password;
    host.savePassword = true;
  }
  if (privateKey) {
    host.identityFileId = orgKeyId(namespace, catalogHost.id);
  } else if (host.identityFileId?.startsWith("orgkey:")) {
    host.identityFileId = undefined;
  }
  if (password && privateKey) {
    host.authMethod = "auto";
    host.useSshAgent = false;
  } else if (privateKey) {
    host.authMethod = "key";
    host.useSshAgent = false;
  } else if (password) {
    host.authMethod = "password";
    host.useSshAgent = false;
  }
};

const applyCatalogStartup = (host: Host, catalogHost: OrgCatalogHost): void => {
  if (
    catalogHost.startupCommand === undefined
    && catalogHost.startupCommandRunMode === undefined
    && catalogHost.startupCommandRules === undefined
  ) {
    return;
  }

  const rules = Array.isArray(catalogHost.startupCommandRules)
    ? catalogHost.startupCommandRules
      .filter((rule): rule is { expect: string; send: string } => Boolean(rule) && typeof rule === "object")
      .map((rule) => ({
        expect: typeof rule.expect === "string" ? rule.expect : String(rule.expect ?? ""),
        send: typeof rule.send === "string" ? rule.send : String(rule.send ?? ""),
      }))
    : [];
  const command = typeof catalogHost.startupCommand === "string" ? catalogHost.startupCommand : "";
  const mode = catalogHost.startupCommandRunMode;

  if (mode === "rules") {
    host.startupCommand = undefined;
    host.startupCommandRunMode = "rules";
    host.startupCommandRules = rules.length > 0 ? rules : undefined;
    return;
  }

  host.startupCommand = command || undefined;
  host.startupCommandRunMode = mode === "lineDelay" ? "lineDelay" : undefined;
  host.startupCommandRules = rules.length > 0 ? rules : undefined;
};

/**
 * Applies client-only connection features that the center now exposes in its
 * host editor (jump chain, proxy, environment variables). Uses only existing
 * Host fields; no client data model change.
 */
export const applyOrgCatalogExtras = (host: Host, catalogHost: OrgCatalogHost): void => {
  const extra = catalogHost as unknown as Record<string, unknown>;

  if ("hostChain" in extra) {
    const chain = extra.hostChain;
    if (chain === null) {
      host.hostChain = undefined;
    } else if (chain && typeof chain === "object") {
      const ids = (chain as { hostIds?: unknown }).hostIds;
      if (Array.isArray(ids)) {
        const hostIds = ids
          .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
          .map((id) => id.trim());
        host.hostChain = hostIds.length > 0 ? { hostIds } : undefined;
      }
    }
  }

  if ("proxyConfig" in extra) {
    const proxy = extra.proxyConfig;
    if (proxy === null) {
      host.proxyConfig = undefined;
    } else if (proxy && typeof proxy === "object") {
      const record = proxy as Record<string, unknown>;
      const type = record.type;
      if ((type === "http" || type === "socks5" || type === "command") && typeof record.host === "string") {
        host.proxyConfig = {
          type,
          host: record.host,
          port: typeof record.port === "number" ? record.port : 0,
          command: typeof record.command === "string" ? record.command : undefined,
          username: typeof record.username === "string" ? record.username : undefined,
          password: typeof record.password === "string" ? record.password : undefined,
        };
      }
    }
  }

  if ("environmentVariables" in extra) {
    const vars = extra.environmentVariables;
    if (Array.isArray(vars)) {
      const environmentVariables = vars
        .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
        .map((item) => ({
          name: typeof item.name === "string" ? item.name.trim() : "",
          value: typeof item.value === "string" ? item.value : "",
        }))
        .filter((item) => item.name.length > 0);
      host.environmentVariables = environmentVariables.length > 0 ? environmentVariables : undefined;
    }
  }
};

export const applyOrgCenterCatalog = (
  hosts: Host[],
  customGroups: string[],
  center: OrgCenterConnection,
  catalog: OrgCatalog,
  keys: SSHKey[] = [],
): { hosts: Host[]; customGroups: string[]; keys: SSHKey[]; changed: boolean } => {
  const namespace = catalogIdNamespace(center, catalog);
  const incomingIds = new Set(catalog.hosts.map((host) => orgHostId(namespace, host.id)));
  const incomingKeyIds = new Set(
    catalog.hosts.filter((host) => host.privateKey?.trim()).map((host) => orgKeyId(namespace, host.id)),
  );
  const existingById = new Map(hosts.map((host) => [host.id, host]));
  const existingKeysById = new Map(keys.map((key) => [key.id, key]));
  const kept = hosts.filter((host) => !isOrgCenterHost(host, center.id) || incomingIds.has(host.id));

  const merged = [...kept];
  for (const catalogHost of catalog.hosts) {
    const id = orgHostId(namespace, catalogHost.id);
    const existing = existingById.get(id) ?? existingById.get(orgHostId(center.id, catalogHost.id));
    const next = hostFromCatalog(center, catalogHost, existing, catalog.center.id);
    const index = merged.findIndex((host) => host.id === id);
    if (index >= 0) {
      merged[index] = next;
    } else {
      merged.push(next);
    }
  }

  const keptKeys = keys.filter((key) => {
    if (isOrgCenterKey(key, center.id) || isOrgCenterKey(key, namespace)) {
      return incomingKeyIds.has(key.id);
    }
    return true;
  });
  const mergedKeys = [...keptKeys];
  for (const catalogHost of catalog.hosts) {
    const nextKey = sshKeyFromCatalog(
      { ...center, name: catalog.center?.name || center.name },
      catalogHost,
      namespace,
      existingKeysById.get(orgKeyId(namespace, catalogHost.id))
        ?? existingKeysById.get(orgKeyId(center.id, catalogHost.id)),
    );
    if (!nextKey) continue;
    const index = mergedKeys.findIndex((key) => key.id === nextKey.id);
    if (index >= 0) mergedKeys[index] = nextKey;
    else mergedKeys.push(nextKey);
  }

  const groupSet = new Set(customGroups);
  const addCatalogGroup = (catalogGroup: string) => {
    for (const path of collectGroupPaths(catalogGroupPath(center.name, catalogGroup))) {
      groupSet.add(path);
    }
  };
  for (const catalogHost of catalog.hosts) {
    addCatalogGroup(catalogHost.group);
  }
  if (Array.isArray(catalog.groups)) {
    for (const group of catalog.groups) {
      addCatalogGroup(group);
    }
  }

  const nextGroups = [...groupSet];
  const changed = merged.length !== hosts.length
    || merged.some((host, index) => host !== hosts[index])
    || mergedKeys.length !== keys.length
    || mergedKeys.some((key, index) => key !== keys[index])
    || nextGroups.length !== customGroups.length
    || nextGroups.some((group, index) => group !== customGroups[index]);

  return { hosts: merged, customGroups: nextGroups, keys: mergedKeys, changed };
};

export const removeOrgCenterHosts = (
  hosts: Host[],
  centerId: string,
): Host[] => hosts.filter((host) => !isOrgCenterHost(host, centerId));

export const removeOrgCenterKeys = (
  keys: SSHKey[],
  center: Pick<OrgCenterConnection, "id" | "remoteCenterId">,
): SSHKey[] => keys.filter((key) =>
  !isOrgCenterKey(key, center.id)
  && !(center.remoteCenterId && isOrgCenterKey(key, center.remoteCenterId))
);
