import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  CheckSquare,
  CloudDownload,
  FileCode2,
  FileDiff,
  Filter,
  GitBranch,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  UploadCloud,
  User,
} from 'lucide-react';
import { api } from '../api';
import { Environment, MetadataItem, UserStory } from '../types';
import { PreviewDiffFile, SelectiveDiffPanel } from './SelectiveDiffPanel';
import { BranchLink } from './BranchLink';

interface CommitChangesPanelProps {
  story: UserStory;
  env?: Environment;
  gitRepoUrl?: string;
  gitProvider?: string;
  onBack: () => void;
  onCommitted: (jobId: string) => void;
  onOpenBranch?: (branch: string) => void;
}

type SelectedAction = 'COMMIT' | 'DELETE';

interface SelectedComponentEntry {
  key: string;
  type: string;
  fullName: string;
  source: string;
  action: SelectedAction;
  selectiveOverrides?: Record<string, string>;
}

export const CommitChangesPanel: React.FC<CommitChangesPanelProps> = ({
  story,
  env,
  gitRepoUrl,
  gitProvider,
  onBack,
  onCommitted,
  onOpenBranch,
}) => {
  const [mode, setMode] = useState<'SELECTIVE' | 'FILE'>(
    env?.org_auth_method && env.org_auth_method !== 'DEMO' ? 'SELECTIVE' : 'SELECTIVE',
  );
  const [commitMessage, setCommitMessage] = useState(`Selective commit for ${story.story_key}`);
  const [recreateBranch, setRecreateBranch] = useState(false);

  const [orgItems, setOrgItems] = useState<MetadataItem[]>([]);
  const [mainItems, setMainItems] = useState<MetadataItem[]>([]);
  const [loadingMeta, setLoadingMeta] = useState(false);
  const [metaError, setMetaError] = useState<string | null>(null);

  // Filters
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('ALL');
  const [userFilter, setUserFilter] = useState('ALL');
  const [sourceScope, setSourceScope] = useState<'ALL' | 'ORG' | 'MAIN'>('ALL');

  // Selected Cart (Selective Commit)
  const [selectedMap, setSelectedMap] = useState<Map<string, SelectedComponentEntry>>(new Map());

  // Manual entry
  const [manualType, setManualType] = useState('CustomField');
  const [manualName, setManualName] = useState('');
  const [manualAction, setManualAction] = useState<SelectedAction>('DELETE');

  // Direct SFDX File mode
  const [filePath, setFilePath] = useState('force-app/main/default/classes/SampleFeature.cls');
  const [fileAction, setFileAction] = useState<'ADD' | 'MODIFY' | 'DELETE'>('ADD');
  const [fileContent, setFileContent] = useState(
    `public with sharing class SampleFeature {\n    public static String ping() {\n        return 'OK';\n    }\n}\n`,
  );

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadingDiffKey, setLoadingDiffKey] = useState<string | null>(null);
  const [diffPreview, setDiffPreview] = useState<{
    key: string;
    type: string;
    fullName: string;
    source: string;
    files: PreviewDiffFile[];
  } | null>(null);

  const loadMetadata = useCallback(async (forceRefresh = false) => {
    setLoadingMeta(true);
    setMetaError(null);
    try {
      const [mainRes, orgRes] = await Promise.all([
        api.getMainComponents(story.pipeline_id).catch(() => [] as MetadataItem[]),
        env?.org_id
          ? api.getOrgMetadata(env.org_id, story.pipeline_id, forceRefresh)
          : Promise.resolve([] as MetadataItem[]),
      ]);
      setMainItems(mainRes);
      setOrgItems(orgRes);
    } catch (e) {
      setMetaError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingMeta(false);
    }
  }, [env?.org_id, story.pipeline_id]);

  useEffect(() => {
    loadMetadata(false);
  }, [loadMetadata]);

  const combinedList = useMemo(() => {
    const map = new Map<string, MetadataItem & { origin: 'Org' | 'Git main' }>();
    if (sourceScope !== 'MAIN') {
      for (const item of orgItems) {
        map.set(`${item.type}::${item.fullName}`, { ...item, origin: 'Org' });
      }
    }
    if (sourceScope !== 'ORG') {
      for (const item of mainItems) {
        const k = `${item.type}::${item.fullName}`;
        if (!map.has(k)) {
          map.set(k, { ...item, origin: 'Git main' });
        }
      }
    }
    return Array.from(map.values()).sort((a, b) =>
      `${a.type}:${a.fullName}`.localeCompare(`${b.type}:${b.fullName}`),
    );
  }, [orgItems, mainItems, sourceScope]);

  const metadataTypes = useMemo(() => {
    const set = new Set(combinedList.map((m) => m.type));
    return ['ALL', ...Array.from(set).sort()];
  }, [combinedList]);

  const modifiedByUsers = useMemo(() => {
    const set = new Set(
      combinedList.map((m) => m.lastModifiedByName).filter((x): x is string => Boolean(x)),
    );
    return ['ALL', ...Array.from(set).sort()];
  }, [combinedList]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return combinedList.filter((m) => {
      if (typeFilter !== 'ALL' && m.type !== typeFilter) return false;
      if (userFilter !== 'ALL' && m.lastModifiedByName !== userFilter) return false;
      if (!q) return true;
      return (
        m.fullName.toLowerCase().includes(q) ||
        m.type.toLowerCase().includes(q) ||
        (m.lastModifiedByName || '').toLowerCase().includes(q)
      );
    });
  }, [combinedList, typeFilter, userFilter, search]);

  const toggleSelect = (item: MetadataItem & { origin: string }, defaultAction: SelectedAction = 'COMMIT') => {
    const key = `${item.type}::${item.fullName}`;
    setSelectedMap((prev) => {
      const next = new Map(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.set(key, {
          key,
          type: item.type,
          fullName: item.fullName,
          source: item.origin,
          action: item.origin === 'Git main' && env?.org_auth_method !== 'DEMO' ? 'DELETE' : defaultAction,
        });
      }
      return next;
    });
  };

  const setItemAction = (key: string, action: SelectedAction) => {
    setSelectedMap((prev) => {
      const next = new Map(prev);
      const existing = next.get(key);
      if (existing) next.set(key, { ...existing, action });
      return next;
    });
  };

  const selectAllVisible = () => {
    setSelectedMap((prev) => {
      const next = new Map(prev);
      for (const item of filtered.slice(0, 100)) {
        const key = `${item.type}::${item.fullName}`;
        if (!next.has(key)) {
          next.set(key, {
            key,
            type: item.type,
            fullName: item.fullName,
            source: item.origin,
            action: 'COMMIT',
          });
        }
      }
      return next;
    });
  };

  const addManualComponent = () => {
    const name = manualName.trim();
    const type = manualType.trim();
    if (!name || !type) return;
    const key = `${type}::${name}`;
    setSelectedMap((prev) => {
      const next = new Map(prev);
      next.set(key, {
        key,
        type,
        fullName: name,
        source: 'Manual',
        action: manualAction,
      });
      return next;
    });
    setManualName('');
  };

  const openDiffPreview = async (type: string, fullName: string, source: string) => {
    const key = `${type}::${fullName}`;
    setLoadingDiffKey(key);
    setError(null);
    try {
      const res = await api.previewComponentDiff(story.id, { type, fullName });
      if (!res.files || res.files.length === 0) {
        throw new Error(`No retrievable source files found for ${type}: ${fullName}`);
      }
      setDiffPreview({ key, type, fullName, source, files: res.files });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingDiffKey(null);
    }
  };

  const selectedEntries = Array.from(selectedMap.values());
  const selectiveEntries = selectedEntries.filter(
    (e) => e.action === 'COMMIT' && Boolean(e.selectiveOverrides),
  );
  const normalCommitEntries = selectedEntries.filter(
    (e) => e.action === 'COMMIT' && !e.selectiveOverrides,
  );
  const deleteEntries = selectedEntries.filter((e) => e.action === 'DELETE');
  const normalTotalCount = normalCommitEntries.length + deleteEntries.length;

  const handleNormalCommit = async () => {
    setSubmitting(true);
    setError(null);
    try {
      if (mode === 'SELECTIVE') {
        if (normalTotalCount === 0) {
          throw new Error('Select at least one component to commit.');
        }
        const retrieveComponents = normalCommitEntries.map((e) => ({
          type: e.type,
          fullName: e.fullName,
        }));
        const destructiveComponents = deleteEntries.map((e) => ({
          type: e.type,
          fullName: e.fullName,
        }));

        if (retrieveComponents.length > 0 && env?.org_auth_method === 'DEMO') {
          throw new Error(
            `${env.name} is a Demo Org. Switch those items to Destructive Delete, link a real Salesforce Credential, or use Direct SFDX File.`,
          );
        }

        const { jobId } = await api.commitUserStory(story.id, {
          commitMessage:
            commitMessage.trim() === `Selective commit for ${story.story_key}`
              ? `Commit changes for ${story.story_key}`
              : commitMessage.trim() || `Commit changes for ${story.story_key}`,
          recreateBranch,
          commitAction: 'ADD',
          retrieveComponents: retrieveComponents.length > 0 ? retrieveComponents : undefined,
          destructiveComponents: destructiveComponents.length > 0 ? destructiveComponents : undefined,
        });
        onCommitted(jobId);
      } else {
        const fileChanges: {
          filePath: string;
          content?: string;
          action: 'ADD' | 'MODIFY' | 'DELETE';
        }[] = [{ filePath, content: fileAction === 'DELETE' ? undefined : fileContent, action: fileAction }];

        if (fileAction === 'ADD' && filePath.endsWith('.cls')) {
          fileChanges.push({
            filePath: `${filePath}-meta.xml`,
            action: 'ADD',
            content: `<?xml version="1.0" encoding="UTF-8"?>\n<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata">\n    <apiVersion>62.0</apiVersion>\n    <status>Active</status>\n</ApexClass>\n`,
          });
        }

        const { jobId } = await api.commitUserStory(story.id, {
          commitMessage,
          recreateBranch,
          fileChanges,
        });
        onCommitted(jobId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSelectiveCommit = async () => {
    if (selectiveEntries.length === 0) return;
    setSubmitting(true);
    setError(null);
    try {
      const selectiveFileChanges = selectiveEntries.flatMap((e) =>
        Object.entries(e.selectiveOverrides!).map(([pathStr, content]) => ({
          filePath: pathStr,
          content,
          action: 'SELECTIVE_COMMIT' as const,
          metadataType: e.type,
          apiName: e.fullName,
        })),
      );

      const { jobId } = await api.commitUserStory(story.id, {
        commitMessage: commitMessage.trim() || `Selective commit for ${story.story_key}`,
        recreateBranch,
        commitAction: 'SELECTIVE_COMMIT',
        fileChanges: selectiveFileChanges,
      });
      onCommitted(jobId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Breadcrumb */}
      <button
        onClick={onBack}
        className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0176D3] hover:underline"
      >
        <ArrowLeft className="h-3.5 w-3.5" /> Back to User Story ({story.story_key})
      </button>

      {/* Salesforce Lightning Highlights Header */}
      <div className="rounded-lg border border-[#DDDBDA] bg-white shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#E5E5E5] bg-[#F3F3F3]/60 px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-md bg-[#0176D3] text-white">
              <UploadCloud className="h-5 w-5" />
            </div>
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#706E6B]">
                Odapoc Selective Commit
              </div>
              <h2 className="text-lg font-bold text-[#181818]">
                Commit Changes — {story.story_key} ({story.title})
              </h2>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => loadMetadata(true)}
              disabled={loadingMeta}
              className="inline-flex items-center gap-1.5 rounded border border-[#DDDBDA] bg-white px-3 py-2 text-xs font-semibold text-[#444444] hover:bg-[#F3F3F3]"
            >
              <RefreshCw className={`h-3.5 w-3.5 text-[#0176D3] ${loadingMeta ? 'animate-spin' : ''}`} />
              Refresh Metadata
            </button>
            {(mode === 'FILE' || normalTotalCount > 0) && (
              <button
                type="button"
                disabled={submitting}
                onClick={handleNormalCommit}
                className="inline-flex items-center gap-1.5 rounded bg-[#0176D3] px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-[#014486] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <UploadCloud className="h-4 w-4" />
                {submitting
                  ? 'Committing...'
                  : mode === 'SELECTIVE'
                    ? `Commit Changes (${normalTotalCount})`
                    : 'Commit File'}
              </button>
            )}
            {mode === 'SELECTIVE' && selectiveEntries.length > 0 && (
              <button
                type="button"
                disabled={submitting}
                onClick={handleSelectiveCommit}
                className="inline-flex items-center gap-1.5 rounded bg-[#2E844A] px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-[#226838] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <FileDiff className="h-4 w-4" />
                {submitting ? 'Committing...' : `Selective Commit (${selectiveEntries.length})`}
              </button>
            )}
          </div>
        </div>

        {/* Record Context Strip */}
        <div className="grid grid-cols-2 gap-4 px-5 py-3 text-xs md:grid-cols-4">
          <div>
            <div className="text-[#706E6B]">Source Environment</div>
            <div className="mt-0.5 font-semibold text-[#181818]">{env?.name || story.environment_name}</div>
          </div>
          <div>
            <div className="text-[#706E6B]">Salesforce Credential</div>
            <div className="mt-0.5 font-semibold text-[#0176D3]">{env?.org_name || 'Not Linked'}</div>
          </div>
          <div>
            <div className="text-[#706E6B]">Feature Branch</div>
            <div className="mt-0.5">
              {onOpenBranch ? (
                <BranchLink
                  branch={story.feature_branch}
                  gitRepoUrl={gitRepoUrl}
                  gitProvider={gitProvider}
                  onOpenBranch={onOpenBranch}
                />
              ) : (
                <div className="flex items-center gap-1 font-mono font-semibold text-[#014486]">
                  <GitBranch className="h-3.5 w-3.5 text-[#0176D3]" />
                  {story.feature_branch}
                </div>
              )}
            </div>
          </div>
          <div>
            <div className="text-[#706E6B]">Git Base Branch</div>
            <div className="mt-0.5 font-mono font-semibold text-[#181818]">main</div>
          </div>
        </div>
      </div>

      {/* Commit Options Bar */}
      <div className="rounded-lg border border-[#DDDBDA] bg-white p-4 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setMode('SELECTIVE')}
              className={`inline-flex items-center gap-1.5 rounded px-3.5 py-2 text-xs font-semibold ${
                mode === 'SELECTIVE'
                  ? 'bg-[#0176D3] text-white'
                  : 'border border-[#DDDBDA] bg-white text-[#444444] hover:bg-[#F3F3F3]'
              }`}
            >
              <CloudDownload className="h-4 w-4" /> Selective Metadata Commit
            </button>
            <button
              type="button"
              onClick={() => setMode('FILE')}
              className={`inline-flex items-center gap-1.5 rounded px-3.5 py-2 text-xs font-semibold ${
                mode === 'FILE'
                  ? 'bg-[#0176D3] text-white'
                  : 'border border-[#DDDBDA] bg-white text-[#444444] hover:bg-[#F3F3F3]'
              }`}
            >
              <FileCode2 className="h-4 w-4" /> Direct SFDX File
            </button>
          </div>

          <div className="flex min-w-[280px] flex-1 flex-wrap items-center gap-4">
            <div className="min-w-[220px] flex-1">
              <input
                value={commitMessage}
                onChange={(e) => setCommitMessage(e.target.value)}
                placeholder="Commit message..."
                className="w-full rounded border border-[#DDDBDA] bg-white px-3 py-2 text-xs text-[#181818] focus:border-[#0176D3] focus:outline-none"
              />
            </div>

            <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-[#444444]">
              <input
                type="checkbox"
                checked={recreateBranch}
                onChange={(e) => setRecreateBranch(e.target.checked)}
                className="rounded border-[#DDDBDA] text-[#0176D3]"
              />
              Re-Create Feature Branch (from main)
            </label>
          </div>
        </div>

        {error && (
          <div className="mt-3 rounded border border-[#BA0517]/30 bg-[#FEDED8] p-3 text-xs font-medium text-[#BA0517]">
            {error}
          </div>
        )}
      </div>

      {mode === 'SELECTIVE' ? (
        <div className="space-y-4">
          {diffPreview && (
            <SelectiveDiffPanel
              componentType={diffPreview.type}
              componentName={diffPreview.fullName}
              files={diffPreview.files}
              existingOverrides={selectedMap.get(diffPreview.key)?.selectiveOverrides}
              onClose={() => setDiffPreview(null)}
              onApplySelectiveFiles={(fileContents) => {
                setSelectedMap((prev) => {
                  const next = new Map(prev);
                  next.set(diffPreview.key, {
                    key: diffPreview.key,
                    type: diffPreview.type,
                    fullName: diffPreview.fullName,
                    source: diffPreview.source,
                    action: 'COMMIT',
                    selectiveOverrides: fileContents,
                  });
                  return next;
                });
                setDiffPreview(null);
              }}
            />
          )}

          {/* Split-Panel Selective Commit Workspace */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* LEFT PANEL: Available Metadata Grid */}
          <div className="flex flex-col rounded-lg border border-[#DDDBDA] bg-white shadow-xs lg:col-span-7">
            <div className="border-b border-[#E5E5E5] bg-[#F3F3F3]/60 px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-[#181818]">
                    Metadata Grid ({filtered.length} components)
                  </h3>
                  <p className="text-[11px] text-[#706E6B]">
                    Check specific components to selectively commit or delete.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={selectAllVisible}
                  className="inline-flex items-center gap-1 rounded border border-[#DDDBDA] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#0176D3] hover:bg-[#EEF4FF]"
                >
                  <CheckSquare className="h-3.5 w-3.5" /> Select Visible
                </button>
              </div>

              {/* Filters Row */}
              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-4">
                <div className="relative sm:col-span-2">
                  <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-[#706E6B]" />
                  <input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search API name or user..."
                    className="w-full rounded border border-[#DDDBDA] bg-white py-1.5 pl-8 pr-2.5 text-xs text-[#181818] focus:border-[#0176D3] focus:outline-none"
                  />
                </div>
                <div className="relative">
                  <Filter className="pointer-events-none absolute left-2 top-2 h-3.5 w-3.5 text-[#706E6B]" />
                  <select
                    value={typeFilter}
                    onChange={(e) => setTypeFilter(e.target.value)}
                    className="w-full rounded border border-[#DDDBDA] bg-white py-1.5 pl-7 pr-2 text-xs text-[#181818]"
                  >
                    {metadataTypes.map((t) => (
                      <option key={t} value={t}>
                        {t === 'ALL' ? 'All Types' : t}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="relative">
                  <User className="pointer-events-none absolute left-2 top-2 h-3.5 w-3.5 text-[#706E6B]" />
                  <select
                    value={userFilter}
                    onChange={(e) => setUserFilter(e.target.value)}
                    className="w-full rounded border border-[#DDDBDA] bg-white py-1.5 pl-7 pr-2 text-xs text-[#181818]"
                  >
                    {modifiedByUsers.map((u) => (
                      <option key={u} value={u}>
                        {u === 'ALL' ? 'All Users' : u}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="mt-2 flex items-center gap-2 text-[11px]">
                <span className="font-semibold text-[#706E6B]">Source:</span>
                {(['ALL', 'ORG', 'MAIN'] as const).map((sc) => (
                  <button
                    key={sc}
                    type="button"
                    onClick={() => setSourceScope(sc)}
                    className={`rounded px-2 py-0.5 font-semibold ${
                      sourceScope === sc
                        ? 'bg-[#0176D3] text-white'
                        : 'bg-white text-[#444444] ring-1 ring-[#DDDBDA]'
                    }`}
                  >
                    {sc === 'ALL' ? 'Org + Git main' : sc === 'ORG' ? 'Source Org' : 'Git main'}
                  </button>
                ))}
              </div>
            </div>

            {metaError && <div className="p-3 text-xs text-[#BA0517]">{metaError}</div>}

            <div className="max-h-[420px] flex-1 overflow-y-auto">
              {loadingMeta ? (
                <div className="p-8 text-center text-xs text-[#706E6B]">
                  Loading live Salesforce metadata index...
                </div>
              ) : filtered.length === 0 ? (
                <div className="p-8 text-center text-xs text-[#706E6B]">
                  No metadata components match your filters.
                </div>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 border-b border-[#DDDBDA] bg-[#F3F3F3] text-[#444444]">
                    <tr>
                      <th className="w-8 p-2.5"></th>
                      <th className="p-2.5 font-semibold">Type</th>
                      <th className="p-2.5 font-semibold">Name</th>
                      <th className="p-2.5 font-semibold">Modified By</th>
                      <th className="p-2.5 text-right font-semibold">Diff / Select</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E5E5E5]">
                    {filtered.slice(0, 300).map((item) => {
                      const key = `${item.type}::${item.fullName}`;
                      const selected = selectedMap.get(key);
                      const isDiffLoading = loadingDiffKey === key;
                      return (
                        <tr
                          key={key}
                          onClick={() => toggleSelect(item)}
                          className={`cursor-pointer transition ${
                            selected
                              ? selected.action === 'DELETE'
                                ? 'bg-[#FEDED8]/40'
                                : 'bg-[#EEF4FF]'
                              : 'hover:bg-[#F3F3F3]/60'
                          }`}
                        >
                          <td className="p-2.5">
                            <input
                              type="checkbox"
                              checked={Boolean(selected)}
                              onChange={() => {}}
                              className="rounded border-[#DDDBDA] text-[#0176D3]"
                            />
                          </td>
                          <td className="p-2.5 font-mono text-[#014486]">{item.type}</td>
                          <td className="p-2.5 font-medium text-[#181818]">{item.fullName}</td>
                          <td className="p-2.5 text-[#706E6B]">{item.lastModifiedByName || item.origin}</td>
                          <td className="p-2.5 text-right">
                            <button
                              type="button"
                              disabled={isDiffLoading}
                              onClick={(e) => {
                                e.stopPropagation();
                                openDiffPreview(item.type, item.fullName, item.origin);
                              }}
                              className="inline-flex items-center gap-1 rounded border border-[#DDDBDA] bg-white px-2 py-1 text-[11px] font-semibold text-[#0176D3] hover:bg-[#EEF4FF] disabled:opacity-50"
                            >
                              <FileDiff className="h-3 w-3" />
                              {isDiffLoading ? 'Loading...' : 'Diff'}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>

            {/* Manual Component Adder */}
            <div className="border-t border-[#E5E5E5] bg-[#FAFAFA] p-3">
              <div className="mb-1.5 text-[11px] font-semibold text-[#706E6B]">
                Add Unlisted Component Manually
              </div>
              <div className="flex flex-wrap gap-2">
                <select
                  value={manualType}
                  onChange={(e) => setManualType(e.target.value)}
                  className="rounded border border-[#DDDBDA] bg-white px-2 py-1.5 text-xs"
                >
                  <option value="CustomField">CustomField</option>
                  <option value="ApexClass">ApexClass</option>
                  <option value="ApexTrigger">ApexTrigger</option>
                  <option value="Flow">Flow</option>
                  <option value="CustomObject">CustomObject</option>
                  <option value="PermissionSet">PermissionSet</option>
                  <option value="Profile">Profile</option>
                  <option value="Layout">Layout</option>
                </select>
                <input
                  value={manualName}
                  onChange={(e) => setManualName(e.target.value)}
                  placeholder="API Name (e.g. Asset.Test__c)"
                  className="min-w-[160px] flex-1 rounded border border-[#DDDBDA] bg-white px-2.5 py-1.5 font-mono text-xs"
                />
                <select
                  value={manualAction}
                  onChange={(e) => setManualAction(e.target.value as SelectedAction)}
                  className="rounded border border-[#DDDBDA] bg-white px-2 py-1.5 text-xs"
                >
                  <option value="COMMIT">Add / Modify</option>
                  <option value="DELETE">Destructive Delete</option>
                </select>
                <button
                  type="button"
                  onClick={addManualComponent}
                  className="inline-flex items-center gap-1 rounded bg-[#0176D3] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#014486]"
                >
                  <Plus className="h-3.5 w-3.5" /> Add
                </button>
              </div>
            </div>
          </div>

          {/* RIGHT PANEL: Selected Metadata Cart */}
          <div className="flex flex-col rounded-lg border border-[#DDDBDA] bg-white shadow-xs lg:col-span-5">
            <div className="flex items-center justify-between border-b border-[#E5E5E5] bg-[#F3F3F3]/60 px-4 py-3">
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-[#181818]">
                  Selected Components ({selectedEntries.length})
                </h3>
                <div className="mt-0.5 flex gap-2 text-[11px]">
                  <span className="font-semibold text-[#0176D3]">{normalCommitEntries.length} Add / Modify</span>
                  <span className="text-[#DDDBDA]">•</span>
                  <span className="font-semibold text-[#2E844A]">{selectiveEntries.length} Selective</span>
                  <span className="text-[#DDDBDA]">•</span>
                  <span className="font-semibold text-[#BA0517]">{deleteEntries.length} Delete</span>
                </div>
              </div>
              {selectedEntries.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedMap(new Map())}
                  className="text-xs font-semibold text-[#BA0517] hover:underline"
                >
                  Clear All
                </button>
              )}
            </div>

            <div className="max-h-[490px] flex-1 divide-y divide-[#E5E5E5] overflow-y-auto">
              {selectedEntries.length === 0 ? (
                <div className="p-8 text-center text-xs text-[#706E6B]">
                  No components selected yet. Click any row in the Metadata Grid on the left to add it to this selective commit.
                </div>
              ) : (
                selectedEntries.map((entry) => (
                  <div key={entry.key} className="flex items-center justify-between gap-2 px-4 py-2.5 text-xs">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-semibold text-[#181818]">{entry.fullName}</span>
                        {entry.selectiveOverrides && (
                          <span className="rounded bg-[#DEF9F3] px-1.5 py-0.5 text-[10px] font-bold text-[#2E844A]">
                            Hunks Staged
                          </span>
                        )}
                      </div>
                      <div className="font-mono text-[11px] text-[#014486]">{entry.type}</div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {entry.action === 'COMMIT' && (
                        <button
                          type="button"
                          onClick={() => openDiffPreview(entry.type, entry.fullName, entry.source)}
                          className="inline-flex items-center gap-1 rounded border border-[#DDDBDA] bg-white px-2 py-1 text-[11px] font-semibold text-[#0176D3] hover:bg-[#EEF4FF]"
                          title="Inspect diff & select specific hunks"
                        >
                          <FileDiff className="h-3 w-3" /> Diff
                        </button>
                      )}
                      <select
                        value={entry.action}
                        onChange={(e) => setItemAction(entry.key, e.target.value as SelectedAction)}
                        className={`rounded border px-2 py-1 text-[11px] font-bold ${
                          entry.action === 'DELETE'
                            ? 'border-[#BA0517]/40 bg-[#FEDED8] text-[#BA0517]'
                            : 'border-[#0176D3]/40 bg-[#EEF4FF] text-[#014486]'
                        }`}
                      >
                        <option value="COMMIT">
                          {entry.selectiveOverrides ? 'Selective Commit' : 'Add / Modify'}
                        </option>
                        <option value="DELETE">Destructive Delete</option>
                      </select>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedMap((prev) => {
                            const next = new Map(prev);
                            next.delete(entry.key);
                            return next;
                          });
                        }}
                        className="rounded p-1 text-[#706E6B] hover:bg-[#FEDED8] hover:text-[#BA0517]"
                        title="Remove from selective commit"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
        </div>
      ) : (
        /* Direct SFDX File Panel */
        <div className="rounded-lg border border-[#DDDBDA] bg-white p-5 shadow-xs space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label className="mb-1 block text-xs font-semibold text-[#444444]">SFDX File Path</label>
              <input
                value={filePath}
                onChange={(e) => setFilePath(e.target.value)}
                className="w-full rounded border border-[#DDDBDA] bg-white px-3 py-2 font-mono text-xs text-[#181818]"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-[#444444]">Git Operation</label>
              <select
                value={fileAction}
                onChange={(e) => setFileAction(e.target.value as 'ADD' | 'MODIFY' | 'DELETE')}
                className="w-full rounded border border-[#DDDBDA] bg-white px-3 py-2 text-xs text-[#181818]"
              >
                <option value="ADD">Add / Create</option>
                <option value="MODIFY">Modify</option>
                <option value="DELETE">Delete File in Git</option>
              </select>
            </div>
          </div>
          {fileAction !== 'DELETE' && (
            <div>
              <label className="mb-1 block text-xs font-semibold text-[#444444]">Source Content</label>
              <textarea
                rows={10}
                value={fileContent}
                onChange={(e) => setFileContent(e.target.value)}
                className="w-full rounded border border-[#DDDBDA] bg-[#FAFAFA] p-3 font-mono text-xs text-[#181818]"
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
};
