import { useState, useEffect, useRef } from 'react';
import { useSearchParams, useNavigate } from 'react-router';
import { Database } from '../components/icons';
import { useToast } from '../components/ToastProvider';
import { useDialog } from '../components/ConfirmDialog';
import { followDatabaseOperation } from '../utils/database-operations';
import { saveFile } from '../utils/save-file';
import { systemApi } from '../api';
import type { SandboxStatus, DatabaseStatus, BackupInfo, DatabaseStats } from '../api';
import type { ToolDependenciesResponse } from '../api/endpoints/misc';
import { SystemTabContent } from './SystemTabContent';
import { DatabaseTabContent } from './DatabaseTabContent';

const errorText = (err: unknown, fallback: string) =>
  err instanceof Error && err.message ? err.message : fallback;

export function SystemPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const toast = useToast();
  const { confirm } = useDialog();

  type TabId = 'system' | 'database';
  const TAB_LABELS: Record<TabId, string> = { system: 'System', database: 'Database' };

  const tabParam = searchParams.get('tab') as TabId | null;
  const activeTab: TabId =
    tabParam && (['system', 'database'] as string[]).includes(tabParam) ? tabParam : 'system';
  const setTab = (tab: TabId) => {
    const params = new URLSearchParams(searchParams);
    params.set('tab', tab);
    navigate({ search: params.toString() }, { replace: true });
  };

  // System status
  const [sandboxStatus, setSandboxStatus] = useState<SandboxStatus | null>(null);
  const [databaseStatus, setDatabaseStatus] = useState<DatabaseStatus | null>(null);
  const [systemVersion, setSystemVersion] = useState<string>('');
  const [systemUptime, setSystemUptime] = useState<number>(0);
  const [isLoadingSystem, setIsLoadingSystem] = useState(false);

  // Tool dependencies
  const [toolDeps, setToolDeps] = useState<ToolDependenciesResponse | null>(null);
  const [isLoadingDeps, setIsLoadingDeps] = useState(false);

  // Database operations state
  const [dbOperationRunning, setDbOperationRunning] = useState(false);
  const [dbOperationType, setDbOperationType] = useState<string>('');
  const [dbOperationOutput, setDbOperationOutput] = useState<string[]>([]);
  const [dbOperationResult, setDbOperationResult] = useState<'success' | 'failure' | null>(null);
  // Null until the admin key has opened the list.
  const [backups, setBackups] = useState<BackupInfo[] | null>(null);
  const [dbStats, setDbStats] = useState<DatabaseStats | null>(null);
  const [adminKey, setAdminKey] = useState<string>('');
  const [adminKeyError, setAdminKeyError] = useState<string>('');

  // CSV operation states
  const [csvExportLoading, setCsvExportLoading] = useState<string | null>(null);
  const [csvImportLoading, setCsvImportLoading] = useState(false);
  const [csvImportTable, setCsvImportTable] = useState<string>('expenses');

  const mounted = useRef(true);

  // Load system status on mount
  useEffect(() => {
    mounted.current = true;
    loadSystemStatus();
    loadToolDependencies();
    return () => {
      mounted.current = false;
    };
  }, []);

  const loadSystemStatus = async () => {
    setIsLoadingSystem(true);
    try {
      const healthData = await systemApi.health();
      setSandboxStatus(healthData.sandbox ?? null);
      setDatabaseStatus(healthData.database ?? null);
      setSystemVersion(healthData.version);
      setSystemUptime(healthData.uptime);
    } catch {
      // API client handles error reporting
    } finally {
      setIsLoadingSystem(false);
    }
  };

  // The server gives these only to the holder of the admin key.
  const loadDatabaseDetails = async () => {
    if (!adminKey) return;
    try {
      const [stats, list] = await Promise.all([
        systemApi.databaseStats(adminKey),
        systemApi.listBackups(adminKey),
      ]);
      setDbStats(stats);
      setBackups(list.backups);
      setAdminKeyError('');
    } catch (err) {
      setBackups(null);
      setAdminKeyError(errorText(err, 'The database details did not load'));
    }
  };

  const refresh = () => {
    loadSystemStatus();
    loadDatabaseDetails();
  };

  const loadToolDependencies = async () => {
    setIsLoadingDeps(true);
    try {
      const data = await systemApi.toolDependencies();
      setToolDeps(data);
    } catch {
      // API client handles error reporting
    } finally {
      setIsLoadingDeps(false);
    }
  };

  // CSV export handler
  const handleCsvExport = async (table: string) => {
    setCsvExportLoading(table);
    try {
      const csv = await systemApi.exportCsvTable(table, adminKey || undefined);
      saveFile(
        new Blob([csv], { type: 'text/csv' }),
        `ownpilot-${table}-${new Date().toISOString().split('T')[0]}.csv`
      );
      toast.success(`${table} exported`);
    } catch {
      // The API client has shown the error.
    } finally {
      setCsvExportLoading(null);
    }
  };

  // CSV import handler
  const handleCsvImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setCsvImportLoading(true);
    try {
      const text = await file.text();
      const result = await systemApi.importCsv(csvImportTable, text, adminKey || undefined);
      const imported = `Imported ${result.imported} ${result.imported === 1 ? 'row' : 'rows'}`;
      if (result.errors > 0) {
        toast.warning([`${imported}, ${result.errors} refused.`, ...result.reasons].join(' '));
      } else {
        toast.success(imported);
      }
      refresh();
    } catch {
      // The API client has shown the error.
    } finally {
      setCsvImportLoading(false);
      e.target.value = '';
    }
  };

  // Starts work on the server and follows it, because only its end says whether it worked.
  const runDbOperation = async (operationType: string, start: () => Promise<unknown>) => {
    setDbOperationRunning(true);
    setDbOperationType(operationType);
    setDbOperationOutput([`${operationType} started...`]);
    setDbOperationResult(null);

    try {
      await start();
      const end = await followDatabaseOperation(
        adminKey || undefined,
        (lines) => lines.length > 0 && setDbOperationOutput(lines),
        () => mounted.current
      );
      if (!end) return;
      if (end.error) setDbOperationOutput((lines) => [...lines, end.error!]);
      setDbOperationResult(end.ok ? 'success' : 'failure');
      refresh();
    } catch (err) {
      setDbOperationOutput([errorText(err, `${operationType} failed`)]);
      setDbOperationResult('failure');
    } finally {
      setDbOperationRunning(false);
    }
  };

  const startOnServer = (endpoint: string, body: Record<string, unknown>) => () =>
    systemApi.databaseOperation(endpoint, body, adminKey || undefined);

  const createBackup = () => runDbOperation('Backup', startOnServer('backup', { format: 'sql' }));
  const runMaintenance = (type: string) =>
    runDbOperation(`Maintenance (${type})`, startOnServer('maintenance', { type }));
  const importJson = (data: Record<string, unknown>) =>
    runDbOperation('Import', () =>
      systemApi.importJson(data, { truncate: false }, adminKey || undefined)
    );

  const restoreBackup = async (filename: string) => {
    const yes = await confirm({
      title: 'Restore this backup?',
      message: `Everything in the database is replaced by ${filename}. What was added since then is lost, so create a backup of today first. Restart OwnPilot afterwards, and log in with the password of that day.`,
      confirmText: 'Restore',
      variant: 'danger',
    });
    if (yes) await runDbOperation('Restore', startOnServer('restore', { filename }));
  };

  const deleteBackup = async (filename: string) => {
    const yes = await confirm({
      title: 'Delete this backup?',
      message: `${filename} is deleted from the server. This cannot be undone.`,
      confirmText: 'Delete',
      variant: 'danger',
    });
    if (!yes) return;
    try {
      await systemApi.deleteBackup(filename, adminKey || undefined);
      toast.success('Backup deleted');
      loadDatabaseDetails();
    } catch (err) {
      toast.error(errorText(err, 'The backup was not deleted'));
    }
  };

  // Group tool deps by category
  const depsByCategory = toolDeps
    ? Object.entries(
        [...toolDeps.packages, ...toolDeps.cliTools].reduce(
          (acc, dep) => {
            (acc[dep.category] ??= []).push(dep);
            return acc;
          },
          {} as Record<string, typeof toolDeps.packages>
        )
      )
    : [];

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <header className="flex flex-wrap items-center justify-between gap-3 px-4 sm:px-6 py-4 border-b border-border dark:border-dark-border">
        <div>
          <h2 className="text-lg font-semibold text-text-primary dark:text-dark-text-primary">
            System
          </h2>
          <p className="text-sm text-text-muted dark:text-dark-text-muted">
            Appearance, tool dependencies, Docker sandbox, database management, and system info
          </p>
        </div>
      </header>

      {/* Tab Bar */}
      <div className="flex overflow-x-auto overflow-y-hidden whitespace-nowrap border-b border-border dark:border-dark-border px-4 sm:px-6">
        {(['system', 'database'] as TabId[]).map((tab) => (
          <button
            key={tab}
            onClick={() => setTab(tab)}
            className={`flex items-center gap-1.5 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors -mb-px ${
              activeTab === tab
                ? 'border-primary text-primary'
                : 'border-transparent text-text-muted dark:text-dark-text-muted hover:text-text-secondary dark:hover:text-dark-text-secondary hover:border-border dark:hover:border-dark-border'
            }`}
          >
            {tab === 'database' && <Database className="w-3.5 h-3.5" />}
            {TAB_LABELS[tab]}
          </button>
        ))}
      </div>

      {activeTab === 'system' && (
        <SystemTabContent
          sandboxStatus={sandboxStatus}
          toolDeps={toolDeps}
          systemVersion={systemVersion}
          systemUptime={systemUptime}
          isLoadingSystem={isLoadingSystem}
          isLoadingDeps={isLoadingDeps}
          onLoadSystemStatus={loadSystemStatus}
          onLoadToolDependencies={loadToolDependencies}
          depsByCategory={depsByCategory}
        />
      )}

      {activeTab === 'database' && (
        <DatabaseTabContent
          databaseStatus={databaseStatus}
          backups={backups}
          dbStats={dbStats}
          dbOperationRunning={dbOperationRunning}
          dbOperationType={dbOperationType}
          dbOperationOutput={dbOperationOutput}
          dbOperationResult={dbOperationResult}
          adminKey={adminKey}
          adminKeyError={adminKeyError}
          onAdminKeyChange={setAdminKey}
          onAdminKeySubmit={loadDatabaseDetails}
          onRefresh={refresh}
          onCreateBackup={createBackup}
          onRunMaintenance={runMaintenance}
          onRestoreBackup={restoreBackup}
          onDeleteBackup={deleteBackup}
          onImportJson={importJson}
          onCsvExport={handleCsvExport}
          csvExportLoading={csvExportLoading}
          csvImportLoading={csvImportLoading}
          csvImportTable={csvImportTable}
          onCsvImportTableChange={setCsvImportTable}
          onCsvImport={handleCsvImport}
        />
      )}
    </div>
  );
}
