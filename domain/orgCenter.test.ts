import test from "node:test";
import assert from "node:assert/strict";
import {
  applyOrgCenterCatalog,
  catalogGroupPath,
  hostFromCatalog,
  isAnyOrgCenterHost,
  isOrgCenterGroup,
  isOrgCenterRootGroup,
  orgCenterGroupMoveBlockReason,
  orgCenterConnectionForHost,
  orgCenterForGroup,
  orgCenterHostSnapshotFromHost,
  canCreateHostInGroup,
  canCreateHostInOrgCenterGroup,
  orgCenterHostInputFromHost,
  orgCenterHostMoveBlockReason,
  orgCenterCanWrite,
  orgCenterRemoteHostId,
  orgCenterRootGroup,
  normalizeOrgCenterPermission,
  orgHostId,
  removeOrgCenterGroupConfigs,
  removeOrgCenterGroups,
  removeOrgCenterHosts,
  ungroupLocalHostsInOrgCenterGroups,
  type OrgCatalog,
  type OrgCenterConnection,
} from "./orgCenter.ts";
import type { Host, SSHKey } from "./models.ts";
const center: OrgCenterConnection = {
  id: "center-1",
  url: "http://ops.example.com:4780",
  apiKey: "ncc_abc",
  name: "Ops",
};

const catalog = (hosts: OrgCatalog["hosts"]): OrgCatalog => ({
  version: 1,
  center: { id: "remote", name: "Ops" },
  generatedAt: 1,
  hosts,
});

test("org host ids are stable per center and catalog id", () => {
  assert.equal(orgHostId("c1", "h1"), "org:c1:h1");
});

test("catalog group is nested under the center name", () => {
  assert.equal(catalogGroupPath("Ops", "production/web"), "Ops/production/web");
  assert.equal(catalogGroupPath("Ops", ""), "Ops");
});

test("applyOrgCenterCatalog inserts hosts and group paths", () => {
  const result = applyOrgCenterCatalog([], [], center, catalog([
    {
      id: "h1",
      label: "web-1",
      hostname: "10.0.1.12",
      port: 22,
      username: "deploy",
      group: "production/web",
      tags: ["prod"],
      os: "linux",
      protocol: "ssh",
      notes: "",
      updatedAt: 1,
    },
  ]));
  assert.equal(result.hosts.length, 1);
  assert.equal(result.hosts[0].id, "org:remote:h1");
  assert.equal(result.hosts[0].orgCenterId, "center-1");
  assert.equal(result.hosts[0].hostname, "10.0.1.12");
  assert.equal(result.hosts[0].group, "Ops/production/web");
  assert.deepEqual(result.customGroups, ["Ops", "Ops/production", "Ops/production/web"]);
  assert.notEqual(result.hosts[0].useSshAgent, true);
});

test("applyOrgCenterCatalog keeps empty catalog groups under the center name", () => {
  const result = applyOrgCenterCatalog([], [], center, {
    version: 1,
    center: { id: "remote", name: "Ops" },
    generatedAt: 1,
    groups: ["staging/empty"],
    hosts: [],
  });
  assert.deepEqual(result.customGroups, ["Ops", "Ops/staging", "Ops/staging/empty"]);
  assert.equal(result.hosts.length, 0);
});

test("catalog hosts do not require a system SSH agent", () => {
  const host = hostFromCatalog(center, {
    id: "h1",
    label: "web-1",
    hostname: "10.0.1.12",
    port: 22,
    username: "deploy",
    group: "",
    tags: [],
    os: "linux",
    protocol: "ssh",
    notes: "",
    updatedAt: 1,
  });
  assert.notEqual(host.useSshAgent, true);
});

test("catalog sync drops the previous agent-required default but keeps an explicit agent socket", () => {
  const forcedAgent = hostFromCatalog(center, {
    id: "h1",
    label: "web-1",
    hostname: "10.0.1.12",
    port: 22,
    username: "deploy",
    group: "",
    tags: [],
    os: "linux",
    protocol: "ssh",
    notes: "",
    updatedAt: 1,
  });
  const withDefault = { ...forcedAgent, useSshAgent: true as const };
  const stripped = applyOrgCenterCatalog([withDefault], [], center, catalog([{
    id: "h1",
    label: "web-1",
    hostname: "10.0.1.12",
    port: 22,
    username: "deploy",
    group: "",
    tags: [],
    os: "linux",
    protocol: "ssh",
    notes: "",
    updatedAt: 2,
  }]));
  assert.notEqual(stripped.hosts[0].useSshAgent, true);

  const withSocket = { ...forcedAgent, useSshAgent: true as const, identityAgent: "\\\\.\\pipe\\openssh-ssh-agent" };
  const kept = applyOrgCenterCatalog([withSocket], [], center, catalog([{
    id: "h1",
    label: "web-1",
    hostname: "10.0.1.12",
    port: 22,
    username: "deploy",
    group: "",
    tags: [],
    os: "linux",
    protocol: "ssh",
    notes: "",
    updatedAt: 2,
  }]));
  assert.equal(kept.hosts[0].useSshAgent, true);
  assert.equal(kept.hosts[0].identityAgent, "\\\\.\\pipe\\openssh-ssh-agent");
});

test("catalog password and private key are applied for one-click login", () => {
  const privateKey = "-----BEGIN OPENSSH PRIVATE KEY-----\nAAAAB3NzaC1yc2EAAAADAQABAAABAQ\n-----END OPENSSH PRIVATE KEY-----";
  const result = applyOrgCenterCatalog([], [], center, catalog([
    {
      id: "h1",
      label: "web-1",
      hostname: "10.0.1.12",
      port: 22,
      username: "deploy",
      group: "",
      tags: [],
      os: "linux",
      protocol: "ssh",
      notes: "",
      password: "hunter2",
      privateKey,
      passphrase: "phrase",
      updatedAt: 1,
    },
  ]));
  assert.equal(result.hosts[0].password, "hunter2");
  assert.equal(result.hosts[0].savePassword, true);
  assert.equal(result.hosts[0].authMethod, "auto");
  assert.equal(result.hosts[0].useSshAgent, false);
  assert.equal(result.hosts[0].identityFileId, "orgkey:remote:h1");
  assert.equal(result.keys.length, 1);
  assert.equal(result.keys[0].id, "orgkey:remote:h1");
  assert.equal(result.keys[0].privateKey, privateKey);
  assert.equal(result.keys[0].passphrase, "phrase");
  assert.ok(["RSA", "ECDSA", "ED25519"].includes(result.keys[0].type));
});

test("catalog credentials overwrite previous local password on the same org host", () => {
  const existing: Host = {
    ...hostFromCatalog(center, {
      id: "h1",
      label: "web-1",
      hostname: "10.0.1.12",
      port: 22,
      username: "deploy",
      group: "",
      tags: [],
      os: "linux",
      protocol: "ssh",
      notes: "",
      updatedAt: 1,
    }),
    password: "old-local",
  };
  const result = applyOrgCenterCatalog([existing], [], center, catalog([
    {
      id: "h1",
      label: "web-1",
      hostname: "10.0.1.12",
      port: 22,
      username: "deploy",
      group: "",
      tags: [],
      os: "linux",
      protocol: "ssh",
      notes: "",
      password: "from-center",
      updatedAt: 2,
    },
  ]));
  assert.equal(result.hosts[0].password, "from-center");
  assert.equal(result.hosts[0].authMethod, "password");
});

test("catalog sync keeps local icon, color, hostChain, and other client-only settings", () => {
  const existing: Host = {
    ...hostFromCatalog(center, {
      id: "h1",
      label: "old",
      hostname: "10.0.0.1",
      port: 22,
      username: "root",
      group: "",
      tags: [],
      os: "linux",
      protocol: "ssh",
      notes: "old notes",
      updatedAt: 1,
    }),
    iconMode: "custom",
    iconId: "shield",
    iconColorMode: "manual",
    iconColor: "red",
    hostChain: { hostIds: ["local-jump"] },
    theme: "dracula",
    themeOverride: true,
    distroMode: "manual",
    manualDistro: "ubuntu",
  };
  const result = applyOrgCenterCatalog([existing], ["Ops"], center, catalog([{
    id: "h1",
    label: "web-1",
    hostname: "10.0.1.12",
    port: 2222,
    username: "deploy",
    group: "web",
    tags: ["prod"],
    os: "linux",
    protocol: "ssh",
    notes: "入口",
    updatedAt: 2,
  }]));
  assert.equal(result.hosts[0].label, "web-1");
  assert.equal(result.hosts[0].hostname, "10.0.1.12");
  assert.equal(result.hosts[0].notes, "入口");
  assert.equal(result.hosts[0].iconMode, "custom");
  assert.equal(result.hosts[0].iconId, "shield");
  assert.equal(result.hosts[0].iconColorMode, "manual");
  assert.equal(result.hosts[0].iconColor, "red");
  assert.deepEqual(result.hosts[0].hostChain, { hostIds: ["local-jump"] });
  assert.equal(result.hosts[0].theme, "dracula");
  assert.equal(result.hosts[0].themeOverride, true);
  assert.equal(result.hosts[0].manualDistro, "ubuntu");
});

test("applyOrgCenterCatalog updates catalog fields but keeps local secrets", () => {
  const existing: Host = {
    ...hostFromCatalog(center, {
      id: "h1",
      label: "old",
      hostname: "10.0.0.1",
      port: 22,
      username: "root",
      group: "",
      tags: [],
      os: "linux",
      protocol: "ssh",
      notes: "",
      updatedAt: 1,
    }),
    password: "secret",
    identityId: "id-1",
    lastConnectedAt: 99,
    pinned: true,
  };
  const result = applyOrgCenterCatalog([existing], ["Ops"], center, catalog([
    {
      id: "h1",
      label: "web-1",
      hostname: "10.0.1.12",
      port: 2222,
      username: "deploy",
      group: "web",
      tags: ["prod"],
      os: "linux",
      protocol: "ssh",
      notes: "入口",
      updatedAt: 2,
    },
  ]));
  assert.equal(result.hosts.length, 1);
  assert.equal(result.hosts[0].label, "web-1");
  assert.equal(result.hosts[0].hostname, "10.0.1.12");
  assert.equal(result.hosts[0].port, 2222);
  assert.equal(result.hosts[0].username, "deploy");
  assert.equal(result.hosts[0].password, "secret");
  assert.equal(result.hosts[0].identityId, "id-1");
  assert.equal(result.hosts[0].lastConnectedAt, 99);
  assert.equal(result.hosts[0].pinned, true);
});

test("applyOrgCenterCatalog removes hosts deleted on the server and leaves local hosts", () => {
  const local: Host = {
    id: "local-1",
    label: "mine",
    hostname: "127.0.0.1",
    username: "root",
    tags: [],
    os: "linux",
  };
  const stale = hostFromCatalog(center, {
    id: "gone",
    label: "gone",
    hostname: "10.0.0.9",
    port: 22,
    username: "root",
    group: "",
    tags: [],
    os: "linux",
    protocol: "ssh",
    notes: "",
    updatedAt: 1,
  });
  const result = applyOrgCenterCatalog([local, stale], [], center, catalog([]));
  assert.deepEqual(result.hosts.map((host) => host.id), ["local-1"]);
});

test("applyOrgCenterCatalog remaps legacy local ids and keeps secrets", () => {
  const existing: Host = {
    ...hostFromCatalog(center, {
      id: "h1",
      label: "old",
      hostname: "10.0.0.1",
      port: 22,
      username: "root",
      group: "",
      tags: [],
      os: "linux",
      protocol: "ssh",
      notes: "",
      updatedAt: 1,
    }),
    password: "secret",
  };
  assert.equal(existing.id, "org:center-1:h1");
  const result = applyOrgCenterCatalog([existing], [], center, catalog([
    {
      id: "h1",
      label: "web-1",
      hostname: "10.0.1.12",
      port: 22,
      username: "deploy",
      group: "",
      tags: [],
      os: "linux",
      protocol: "ssh",
      notes: "",
      updatedAt: 2,
    },
  ]));
  assert.equal(result.hosts.length, 1);
  assert.equal(result.hosts[0].id, "org:remote:h1");
  assert.equal(result.hosts[0].password, "secret");
});

test("removeOrgCenterHosts only drops that center's hosts", () => {
  const org = hostFromCatalog(center, {
    id: "h1",
    label: "web-1",
    hostname: "10.0.1.12",
    port: 22,
    username: "deploy",
    group: "",
    tags: [],
    os: "linux",
    protocol: "ssh",
    notes: "",
    updatedAt: 1,
  });
  const local: Host = {
    id: "local-1",
    label: "mine",
    hostname: "127.0.0.1",
    username: "root",
    tags: [],
    os: "linux",
  };
  assert.deepEqual(removeOrgCenterHosts([org, local], "center-1").map((host) => host.id), ["local-1"]);
});

test("org groups are the catalog subtree under the center name", () => {
  assert.equal(orgCenterRootGroup(center), "Ops");
  assert.equal(isOrgCenterGroup("Ops", [center]), true);
  assert.equal(isOrgCenterGroup("Ops/production/web", [center]), true);
  assert.equal(isOrgCenterRootGroup("Ops", [center]), true);
  assert.equal(isOrgCenterRootGroup("Ops/production", [center]), false);
  assert.equal(isOrgCenterGroup("Personal", [center]), false);
  assert.equal(isOrgCenterGroup("OpsBackup", [center]), false);
});

test("org groups cannot be unparented from the center root", () => {
  assert.equal(orgCenterGroupMoveBlockReason("Ops", "Renamed", [center]), "org-root-locked");
  assert.equal(orgCenterGroupMoveBlockReason("Ops/production", "production", [center]), "org-group-unparent");
  assert.equal(orgCenterGroupMoveBlockReason("Ops/production/web", "Personal/web", [center]), "org-group-unparent");
  assert.equal(orgCenterGroupMoveBlockReason("Ops/production/web", "", [center]), "org-group-unparent");
  assert.equal(orgCenterGroupMoveBlockReason("Ops/production", "Ops", [center]), "org-group-unparent");
  assert.equal(orgCenterGroupMoveBlockReason("Ops/production/web", "Ops/staging/web", [center]), null);
  assert.equal(orgCenterGroupMoveBlockReason("Ops/production/web", "Ops/web", [center]), null);
  assert.equal(orgCenterGroupMoveBlockReason("Personal", "", [center]), null);
});

test("org hosts cannot move and local hosts cannot enter org groups", () => {
  const org = hostFromCatalog(center, {
    id: "h1",
    label: "web-1",
    hostname: "10.0.1.12",
    port: 22,
    username: "deploy",
    group: "production",
    tags: [],
    os: "linux",
    protocol: "ssh",
    notes: "",
    updatedAt: 1,
  });
  const local: Host = {
    id: "local-1",
    label: "mine",
    hostname: "127.0.0.1",
    username: "root",
    tags: [],
    os: "linux",
    group: "Personal",
  };
  assert.equal(isAnyOrgCenterHost(org), true);
  assert.equal(orgCenterHostMoveBlockReason(org, "Ops/staging", [center]), "org-host-locked");
  assert.equal(orgCenterHostMoveBlockReason(org, "", [center]), "org-host-locked");
  assert.equal(orgCenterHostMoveBlockReason(org, org.group, [center]), null);
  assert.equal(orgCenterHostMoveBlockReason(local, "Ops/production", [center]), "local-into-org-group");
  assert.equal(orgCenterHostMoveBlockReason(local, "Personal", [center]), null);
});

test("removeOrgCenterGroups recycles the independent subtree and ungroups leftover local hosts", () => {
  const org = hostFromCatalog(center, {
    id: "h1",
    label: "web-1",
    hostname: "10.0.1.12",
    port: 22,
    username: "deploy",
    group: "production/web",
    tags: [],
    os: "linux",
    protocol: "ssh",
    notes: "",
    updatedAt: 1,
  });
  const localInOrg: Host = {
    id: "local-1",
    label: "mine",
    hostname: "127.0.0.1",
    username: "root",
    tags: [],
    os: "linux",
    group: "Ops/production",
  };
  const localElsewhere: Host = {
    id: "local-2",
    label: "other",
    hostname: "10.0.0.8",
    username: "root",
    tags: [],
    os: "linux",
    group: "Personal",
  };
  const groups = ["Ops", "Ops/production", "Ops/production/web", "Personal"];
  const configs = groups.map((path) => ({ path }));
  assert.deepEqual(removeOrgCenterGroups(groups, center, [org, localInOrg]), ["Personal"]);
  assert.deepEqual(
    removeOrgCenterGroupConfigs(configs, center, [org]).map((config) => config.path),
    ["Personal"],
  );
  const ungrouped = ungroupLocalHostsInOrgCenterGroups([org, localInOrg, localElsewhere], center);
  assert.equal(ungrouped.find((host) => host.id === "local-1")?.group, undefined);
  assert.equal(ungrouped.find((host) => host.id === "local-2")?.group, "Personal");
  assert.equal(ungrouped.find((host) => host.id === org.id)?.group, "Ops/production/web");
});

test("catalog startup command and lineDelay mode are applied", () => {
  const host = hostFromCatalog(center, {
    id: "h1",
    label: "web-1",
    hostname: "10.0.1.12",
    port: 22,
    username: "deploy",
    group: "",
    tags: [],
    os: "linux",
    protocol: "ssh",
    notes: "",
    startupCommand: "tmux attach || tmux",
    startupCommandRunMode: "lineDelay",
    startupCommandRules: [],
    updatedAt: 1,
  });
  assert.equal(host.startupCommand, "tmux attach || tmux");
  assert.equal(host.startupCommandRunMode, "lineDelay");
  assert.equal(host.startupCommandRules, undefined);
});

test("catalog rule mode applies expect/send and clears the startup command", () => {
  const host = hostFromCatalog(center, {
    id: "h1",
    label: "jump",
    hostname: "10.0.1.1",
    port: 22,
    username: "root",
    group: "",
    tags: [],
    os: "linux",
    protocol: "ssh",
    notes: "",
    startupCommand: "should-not-run",
    startupCommandRunMode: "rules",
    startupCommandRules: [
      { expect: "password:", send: "secret" },
      { expect: "", send: "ssh deploy@10.0.1.12" },
    ],
    updatedAt: 1,
  });
  assert.equal(host.startupCommand, undefined);
  assert.equal(host.startupCommandRunMode, "rules");
  assert.deepEqual(host.startupCommandRules, [
    { expect: "password:", send: "secret" },
    { expect: "", send: "ssh deploy@10.0.1.12" },
  ]);
});

test("catalog startup rules overwrite previous local startup settings on the same org host", () => {
  const existing: Host = {
    ...hostFromCatalog(center, {
      id: "h1",
      label: "web-1",
      hostname: "10.0.1.12",
      port: 22,
      username: "deploy",
      group: "",
      tags: [],
      os: "linux",
      protocol: "ssh",
      notes: "",
      startupCommand: "echo old",
      startupCommandRunMode: "paste",
      updatedAt: 1,
    }),
  };
  const result = applyOrgCenterCatalog([existing], [], center, catalog([{
    id: "h1",
    label: "web-1",
    hostname: "10.0.1.12",
    port: 22,
    username: "deploy",
    group: "",
    tags: [],
    os: "linux",
    protocol: "ssh",
    notes: "",
    startupCommandRunMode: "rules",
    startupCommandRules: [{ expect: "password:", send: "from-center" }],
    updatedAt: 2,
  }]));
  assert.equal(result.hosts[0].startupCommand, undefined);
  assert.equal(result.hosts[0].startupCommandRunMode, "rules");
  assert.deepEqual(result.hosts[0].startupCommandRules, [{ expect: "password:", send: "from-center" }]);
});

test("center permission defaults to read-only unless explicitly readwrite", () => {
  assert.equal(normalizeOrgCenterPermission(undefined), "read");
  assert.equal(normalizeOrgCenterPermission("read"), "read");
  assert.equal(normalizeOrgCenterPermission("readwrite"), "readwrite");
  assert.equal(normalizeOrgCenterPermission("rw"), "readwrite");
  assert.equal(orgCenterCanWrite("read"), false);
  assert.equal(orgCenterCanWrite("readwrite"), true);
});

test("local hosts convert to center payload with relative groups and stored secrets", () => {
  const key: SSHKey = {
    id: "key-1",
    label: "deploy",
    type: "ED25519",
    privateKey: "-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n",
    passphrase: "secret",
    source: "imported",
    category: "key",
    created: 1,
  };
  const host: Host = {
    id: "host-1",
    label: " edge-1 ",
    hostname: " 10.0.3.7 ",
    port: 2222,
    username: " ops ",
    group: "Ops/production/edge",
    tags: ["prod"],
    os: "linux",
    protocol: "ssh",
    deviceType: "network",
    notes: "  edge node  ",
    password: "s3cret",
    savePassword: true,
    identityFileId: "key-1",
    startupCommand: " uptime ",
    startupCommandRunMode: "rules",
    startupCommandRules: [{ expect: "login:", send: "ops" }],
  };

  const input = orgCenterHostInputFromHost(host, [key], { name: "Ops" });
  assert.equal(input.label, "edge-1");
  assert.equal(input.hostname, "10.0.3.7");
  assert.equal(input.port, 2222);
  assert.equal(input.username, "ops");
  assert.equal(input.group, "production/edge");
  assert.equal(input.password, "s3cret");
  assert.equal(input.privateKey, key.privateKey.trim());
  assert.equal(input.passphrase, "secret");
  assert.equal(input.startupCommand, "uptime");
  assert.deepEqual(input.startupCommandRules, [{ expect: "login:", send: "ops" }]);
  assert.equal(input.deviceType, "network");
});

test("unsaved passwords are not pushed to the center", () => {
  const host: Host = {
    id: "host-2",
    label: "web",
    hostname: "10.0.3.9",
    port: 22,
    username: "root",
    tags: [],
    os: "linux",
    password: "draft-only",
    savePassword: false,
  };
  const input = orgCenterHostInputFromHost(host, [], { name: "Ops" });
  assert.equal(input.password, undefined);
  assert.equal(input.group, "");
});

test("host snapshot keeps client-only fields for lossless center storage", () => {
  const host: Host = {
    id: "org:remote-center:host-1",
    label: "edge",
    hostname: "10.0.3.7",
    port: 22,
    username: "ops",
    group: "Ops/production/edge",
    tags: ["prod"],
    os: "linux",
    protocol: "ssh",
    orgCenterId: "center-1",
    identityFileId: "key-1",
    proxyConfig: { type: "socks5", host: "127.0.0.1", port: 1080 } as never,
    iconMode: "custom",
    theme: "flexoki-dark",
    savePassword: true,
  };
  const snapshot = orgCenterHostSnapshotFromHost(host, [], { name: "Ops" });
  assert.equal(snapshot.id, undefined);
  assert.equal(snapshot.orgCenterId, undefined);
  assert.equal(snapshot.savePassword, undefined);
  assert.equal(snapshot.group, "production/edge");
  assert.equal(snapshot.iconMode, "custom");
  assert.equal(snapshot.theme, "flexoki-dark");
  assert.deepEqual(snapshot.proxyConfig, { type: "socks5", host: "127.0.0.1", port: 1080 });
  assert.equal(snapshot.identityFileId, "key-1");
});

test("catalog hosts resolve their center-side id and owning connection", () => {
  const host = { id: "org:remote-center:host-1", orgCenterId: "center-1" };
  const connection: OrgCenterConnection = {
    id: "center-1",
    url: "http://ops.example.com:4780",
    apiKey: "ncc_abc",
    name: "Ops",
    remoteCenterId: "remote-center",
  };
  assert.equal(orgCenterRemoteHostId(host, connection), "host-1");
  assert.equal(orgCenterRemoteHostId({ id: "local", orgCenterId: "" }, connection), null);
  assert.equal(orgCenterConnectionForHost(host, [connection]), connection);
});

test("read-write center folders accept new hosts, read-only folders do not", () => {
  const writable: OrgCenterConnection = { ...center, permission: "readwrite", remoteCenterId: "remote" };
  const readOnly: OrgCenterConnection = {
    id: "center-2",
    url: "http://ro.example.com:4780",
    apiKey: "ncc_ro",
    name: "RO",
    permission: "read",
  };
  assert.equal(orgCenterForGroup("Ops/production/web", [writable]), writable);
  assert.equal(orgCenterForGroup("Servers/web", [writable]), undefined);
  assert.equal(canCreateHostInOrgCenterGroup("Ops/production", [writable]), true);
  assert.equal(canCreateHostInOrgCenterGroup("RO/production", [readOnly]), false);
  assert.equal(canCreateHostInOrgCenterGroup("Servers/web", [writable]), false);
});

test("local and ungrouped paths always accept new hosts", () => {
  const writable: OrgCenterConnection = { ...center, permission: "readwrite", remoteCenterId: "remote" };
  const readOnly: OrgCenterConnection = {
    id: "center-2",
    url: "http://ro.example.com:4780",
    apiKey: "ncc_ro",
    name: "RO",
    permission: "read",
  };
  const centers = [writable, readOnly];
  assert.equal(canCreateHostInGroup("Servers/web", centers), true);
  assert.equal(canCreateHostInGroup("", centers), true);
  assert.equal(canCreateHostInGroup(undefined, centers), true);
  assert.equal(canCreateHostInGroup("Ops/production", centers), true);
  assert.equal(canCreateHostInGroup("RO/production", centers), false);
});

test("catalog extras populate jump chain, proxy, and environment variables", () => {
  const host = hostFromCatalog(center, {
    id: "h-extra",
    label: "edge",
    hostname: "10.0.3.7",
    port: 22,
    username: "ops",
    group: "prod",
    tags: [],
    os: "linux",
    protocol: "ssh",
    notes: "",
    updatedAt: 1,
    hostChain: { hostIds: ["org:remote:jump-1", "org:remote:jump-2"] },
    proxyConfig: { type: "socks5", host: "127.0.0.1", port: 1080, username: "u", password: "p" },
    environmentVariables: [{ name: "APP_ENV", value: "prod" }],
  } as never);
  assert.deepEqual(host.hostChain, { hostIds: ["org:remote:jump-1", "org:remote:jump-2"] });
  assert.deepEqual(host.proxyConfig, {
    type: "socks5",
    host: "127.0.0.1",
    port: 1080,
    command: undefined,
    username: "u",
    password: "p",
  });
  assert.deepEqual(host.environmentVariables, [{ name: "APP_ENV", value: "prod" }]);
});

test("null catalog extras clear existing client values", () => {
  const host = hostFromCatalog(center, {
    id: "h-clear",
    label: "edge",
    hostname: "10.0.3.7",
    port: 22,
    username: "ops",
    group: "prod",
    tags: [],
    os: "linux",
    protocol: "ssh",
    notes: "",
    updatedAt: 1,
    hostChain: null,
    proxyConfig: null,
    environmentVariables: [],
  } as never);
  assert.equal(host.hostChain, undefined);
  assert.equal(host.proxyConfig, undefined);
  assert.equal(host.environmentVariables, undefined);
});
