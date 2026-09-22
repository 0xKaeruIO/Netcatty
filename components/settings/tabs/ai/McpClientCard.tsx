import { FileJson, FolderOpen, Pencil, Plus, RefreshCw, Trash2, X } from "lucide-react";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useI18n } from "../../../../application/i18n/I18nProvider";
import { Button } from "../../../ui/button";
import { SettingCard, SettingsSection, Toggle } from "../../settings-ui";
import { getBridge, type McpClientServerPublic, type McpClientStateResult } from "./types";

type HeaderRow = { key: string; value: string };

type EditorDraft = {
  previousName: string;
  name: string;
  url: string;
  headers: HeaderRow[];
  skipTLSVerify: boolean;
};

const emptyDraft = (): EditorDraft => ({
  previousName: "",
  name: "",
  url: "",
  headers: [{ key: "", value: "" }],
  skipTLSVerify: false,
});

function headersToRows(headers: Record<string, string> | undefined): HeaderRow[] {
  const rows = Object.entries(headers || {}).map(([key, value]) => ({ key, value }));
  return rows.length > 0 ? rows : [{ key: "", value: "" }];
}

function rowsToHeaders(rows: HeaderRow[]): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const row of rows) {
    const key = row.key.trim();
    if (!key) continue;
    headers[key] = row.value;
  }
  return headers;
}

function applyState(
  result: McpClientStateResult,
  setServers: (servers: McpClientServerPublic[]) => void,
  setFilePath: (path: string) => void,
  setNotice: (notice: string | null) => void,
  t: (key: string, values?: Record<string, string | number>) => string,
): boolean {
  if (!result.ok) {
    setNotice(result.error || t("ai.mcpClient.error.generic"));
    return false;
  }
  setServers(result.servers || []);
  if (result.filePath) setFilePath(result.filePath);
  const skipped = (result.skipped || []).filter((item) => item.reason);
  if (skipped.length > 0) {
    setNotice(t("ai.mcpClient.import.skipped", { count: skipped.length }));
  } else {
    setNotice(null);
  }
  return true;
}

export const McpClientCard: React.FC = () => {
  const { t } = useI18n();
  const [servers, setServers] = useState<McpClientServerPublic[]>([]);
  const [filePath, setFilePath] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testingName, setTestingName] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [importText, setImportText] = useState("");
  const [draft, setDraft] = useState<EditorDraft>(emptyDraft);

  const bridge = getBridge();
  const unavailable = !bridge?.aiMcpClientGet;

  const refresh = useCallback(async () => {
    if (!bridge?.aiMcpClientGet) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const result = await bridge.aiMcpClientGet();
      applyState(result, setServers, setFilePath, setNotice, t);
      if (!result.ok) setError(result.error || t("ai.mcpClient.error.generic"));
      else setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [bridge, t]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const beginCreate = useCallback(() => {
    setDraft(emptyDraft());
    setIsEditing(true);
    setShowImport(false);
    setError(null);
  }, []);

  const beginEdit = useCallback((server: McpClientServerPublic) => {
    setDraft({
      previousName: server.name,
      name: server.name,
      url: server.url,
      headers: headersToRows(server.headers),
      skipTLSVerify: server.skipTLSVerify,
    });
    setIsEditing(true);
    setShowImport(false);
    setError(null);
  }, []);

  const resetEditor = useCallback(() => {
    setIsEditing(false);
    setDraft(emptyDraft());
    setError(null);
  }, []);

  const handleSave = useCallback(async () => {
    if (!bridge?.aiMcpClientUpsert) return;
    setSaving(true);
    setError(null);
    try {
      const result = await bridge.aiMcpClientUpsert({
        name: draft.name.trim(),
        url: draft.url.trim(),
        headers: rowsToHeaders(draft.headers),
        skipTLSVerify: draft.skipTLSVerify,
        previousName: draft.previousName || undefined,
      });
      if (applyState(result, setServers, setFilePath, setNotice, t)) {
        resetEditor();
      } else {
        setError(result.error || t("ai.mcpClient.error.generic"));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }, [bridge, draft, resetEditor, t]);

  const handleRemove = useCallback(async (name: string) => {
    if (!bridge?.aiMcpClientRemove) return;
    setSaving(true);
    try {
      const result = await bridge.aiMcpClientRemove(name);
      applyState(result, setServers, setFilePath, setNotice, t);
      if (!result.ok) setError(result.error || t("ai.mcpClient.error.generic"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }, [bridge, t]);

  const handleTest = useCallback(async (name: string) => {
    if (!bridge?.aiMcpClientTest) return;
    setTestingName(name);
    setError(null);
    try {
      const result = await bridge.aiMcpClientTest(name);
      await refresh();
      if (!result.ok) setError(result.error || t("ai.mcpClient.error.testFailed"));
      else setNotice(t("ai.mcpClient.test.ok", { count: result.toolCount ?? 0 }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTestingName(null);
    }
  }, [bridge, refresh, t]);

  const handleImport = useCallback(async () => {
    if (!bridge?.aiMcpClientImport) return;
    setSaving(true);
    setError(null);
    try {
      const result = await bridge.aiMcpClientImport(importText);
      if (applyState(result, setServers, setFilePath, setNotice, t)) {
        setShowImport(false);
        setImportText("");
      } else {
        setError(result.error || t("ai.mcpClient.error.generic"));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }, [bridge, importText, t]);

  const handleOpenFile = useCallback(async () => {
    if (!bridge?.aiMcpClientOpenFile) return;
    const result = await bridge.aiMcpClientOpenFile();
    applyState(result, setServers, setFilePath, setNotice, t);
  }, [bridge, t]);

  const sortedServers = useMemo(
    () => [...servers].sort((a, b) => a.name.localeCompare(b.name)),
    [servers],
  );

  const updateHeader = (index: number, patch: Partial<HeaderRow>) => {
    setDraft((prev) => ({
      ...prev,
      headers: prev.headers.map((row, rowIndex) => (rowIndex === index ? { ...row, ...patch } : row)),
    }));
  };

  return (
    <SettingsSection
      anchorId="ai-mcp-client"
      title={t("ai.mcpClient.title")}
      actions={(
        <>
          <Button variant="outline" size="sm" onClick={() => void refresh()} disabled={loading || unavailable}>
            <RefreshCw size={14} className="mr-2" />
            {t("ai.mcpClient.reload")}
          </Button>
          <Button variant="outline" size="sm" onClick={() => void handleOpenFile()} disabled={unavailable}>
            <FolderOpen size={14} className="mr-2" />
            {t("ai.mcpClient.openFile")}
          </Button>
        </>
      )}
    >
      <SettingCard padded className="space-y-3">
        <p className="text-xs text-muted-foreground/80 leading-5">
          {t("ai.mcpClient.description")}
        </p>
        {filePath ? (
          <p className="text-xs text-muted-foreground/80">
            {t("ai.mcpClient.location")}: <span className="font-mono">{filePath}</span>
          </p>
        ) : null}

        {unavailable ? (
          <p className="text-xs text-muted-foreground">{t("ai.mcpClient.unavailable")}</p>
        ) : null}

        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={beginCreate} disabled={unavailable || isEditing}>
            <Plus size={14} className="mr-2" />
            {t("ai.mcpClient.add")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setShowImport((open) => !open);
              setIsEditing(false);
            }}
            disabled={unavailable}
          >
            <FileJson size={14} className="mr-2" />
            {t("ai.mcpClient.import")}
          </Button>
        </div>

        {showImport ? (
          <div className="space-y-3 rounded-md border border-border/60 p-3">
            <label className="block space-y-1.5 text-sm">
              <span className="text-muted-foreground">{t("ai.mcpClient.import.label")}</span>
              <textarea
                value={importText}
                onChange={(event) => setImportText(event.target.value)}
                placeholder={t("ai.mcpClient.import.placeholder")}
                rows={8}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm font-mono resize-y min-h-[140px]"
              />
            </label>
            <div className="flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={() => setShowImport(false)}>
                {t("common.cancel")}
              </Button>
              <Button size="sm" onClick={() => void handleImport()} disabled={saving || !importText.trim()}>
                {t("ai.mcpClient.import.apply")}
              </Button>
            </div>
          </div>
        ) : null}

        {isEditing ? (
          <div className="space-y-3 rounded-md border border-border/60 p-3">
            <div className="flex items-center justify-between">
              <div className="text-sm font-medium">
                {draft.previousName ? t("ai.mcpClient.editTitle") : t("ai.mcpClient.createTitle")}
              </div>
              <button
                type="button"
                onClick={resetEditor}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted/30 hover:text-foreground transition-colors"
                aria-label={t("common.cancel")}
              >
                <X size={14} />
              </button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1.5 text-sm">
                <span className="text-muted-foreground">{t("ai.mcpClient.name")}</span>
                <input
                  value={draft.name}
                  onChange={(event) => setDraft((prev) => ({ ...prev, name: event.target.value }))}
                  placeholder={t("ai.mcpClient.name.placeholder")}
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                />
              </label>
              <label className="space-y-1.5 text-sm">
                <span className="text-muted-foreground">{t("ai.mcpClient.url")}</span>
                <input
                  value={draft.url}
                  onChange={(event) => setDraft((prev) => ({ ...prev, url: event.target.value }))}
                  placeholder={t("ai.mcpClient.url.placeholder")}
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm font-mono"
                />
              </label>
            </div>
            <div className="space-y-2">
              <div className="text-sm text-muted-foreground">{t("ai.mcpClient.headers")}</div>
              {draft.headers.map((row, index) => (
                <div key={`header-${index}`} className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
                  <input
                    value={row.key}
                    onChange={(event) => updateHeader(index, { key: event.target.value })}
                    placeholder={t("ai.mcpClient.headers.key")}
                    className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm font-mono"
                  />
                  <input
                    value={row.value}
                    onChange={(event) => updateHeader(index, { value: event.target.value })}
                    placeholder={t("ai.mcpClient.headers.value")}
                    className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm font-mono"
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-10 px-2"
                    onClick={() => setDraft((prev) => ({
                      ...prev,
                      headers: prev.headers.filter((_, rowIndex) => rowIndex !== index),
                    }))}
                    disabled={draft.headers.length <= 1}
                  >
                    <Trash2 size={14} />
                  </Button>
                </div>
              ))}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setDraft((prev) => ({ ...prev, headers: [...prev.headers, { key: "", value: "" }] }))}
              >
                <Plus size={14} className="mr-2" />
                {t("ai.mcpClient.headers.add")}
              </Button>
            </div>
            <label className="flex items-center justify-between gap-3 text-sm">
              <span className="text-muted-foreground">{t("ai.mcpClient.skipTLSVerify")}</span>
              <Toggle
                checked={draft.skipTLSVerify}
                onChange={(checked) => setDraft((prev) => ({ ...prev, skipTLSVerify: checked }))}
                ariaLabel={t("ai.mcpClient.skipTLSVerify")}
              />
            </label>
            <div className="flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={resetEditor}>
                {t("common.cancel")}
              </Button>
              <Button size="sm" onClick={() => void handleSave()} disabled={saving || !draft.name.trim() || !draft.url.trim()}>
                {t("common.save")}
              </Button>
            </div>
          </div>
        ) : null}

        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        {notice ? <p className="text-xs text-muted-foreground">{notice}</p> : null}

        {loading ? (
          <p className="text-xs text-muted-foreground">{t("ai.mcpClient.loading")}</p>
        ) : sortedServers.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t("ai.mcpClient.empty")}</p>
        ) : (
          <div className="divide-y divide-border/60 border-t border-border/60">
            {sortedServers.map((server) => (
              <div key={server.name} className="py-3 space-y-1.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm font-medium">{server.name}</div>
                    <div className="text-xs font-mono text-muted-foreground break-all">{server.url}</div>
                    <div className="text-xs text-muted-foreground">
                      {server.status === "connected"
                        ? t("ai.mcpClient.status.connected", { count: server.toolCount ?? 0 })
                        : server.status === "error"
                          ? t("ai.mcpClient.status.error")
                          : t("ai.mcpClient.status.idle")}
                      {server.error ? `: ${server.error}` : ""}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-8 px-2"
                      onClick={() => void handleTest(server.name)}
                      disabled={testingName === server.name}
                    >
                      <RefreshCw size={14} />
                    </Button>
                    <Button variant="ghost" size="sm" className="h-8 px-2" onClick={() => beginEdit(server)}>
                      <Pencil size={14} />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-8 px-2 text-destructive"
                      onClick={() => void handleRemove(server.name)}
                      disabled={saving}
                    >
                      <Trash2 size={14} />
                    </Button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </SettingCard>
    </SettingsSection>
  );
};
