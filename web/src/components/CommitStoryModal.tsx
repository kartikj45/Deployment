import React, { useEffect, useMemo, useState } from 'react';
import { CloudDownload, FileCode2, Filter, Plus, Search, Trash2, UploadCloud, X } from 'lucide-react';
import { api } from '../api';
import { Environment, MetadataItem, UserStory } from '../types';

interface CommitStoryModalProps {
  story: UserStory;
  env?: Environment;
  onClose: () => void;
  onCommitted: (jobId: string) => void;
}

export const CommitStoryModal: React.FC<CommitStoryModalProps> = ({
  story,
  env,
  onClose,
  onCommitted,
}) => {
  const [tab, setTab] = useState<'ORG' | 'DESTRUCTIVE' | 'FILE'>(
    env?.org_auth_method && env.org_auth_method !== 'DEMO' ? 'ORG' : 'FILE',
  );
  const [commitMessage, setCommitMessage] = useState(`Commit ${story.story_key} metadata`);
  const [metadataItems, setMetadataItems] = useState<MetadataItem[]>([]);
  const [mainComponents, setMainComponents] = useState<MetadataItem[]>([]);
  const [loadingMeta, setLoadingMeta] = useState(false);
  const [metaError, setMetaError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('ALL');
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());

  // Destructive custom entry
  const [customDelType, setCustomDelType] = useState('CustomField');
  const [customDelName, setCustomDelName] = useState('');
  const [customDestructiveList, setCustomDestructiveList] = useState<MetadataItem[]>([]);

  const [filePath, setFilePath] = useState('force-app/main/default/classes/SampleFeature.cls');
  const [action, setAction] = useState<'ADD' | 'MODIFY' | 'DELETE'>('ADD');
  const [fileContent, setFileContent] = useState(
    `public with sharing class SampleFeature {\n    public static String ping() {\n        return 'OK';\n    }\n}\n`,
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.getMainComponents(story.pipeline_id).then(setMainComponents).catch(() => {});
    if (!env?.org_id) return;
    setLoadingMeta(true);
    setMetaError(null);
    api
      .getOrgMetadata(env.org_id, story.pipeline_id)
      .then(setMetadataItems)
      .catch((e) => setMetaError(e.message))
      .finally(() => setLoadingMeta(false));
  }, [env?.org_id, story.pipeline_id]);

  const activeSourceList = useMemo(() => {
    if (tab !== 'DESTRUCTIVE') return metadataItems;
    const map = new Map<string, MetadataItem>();
    for (const m of customDestructiveList) map.set(`${m.type}::${m.fullName}`, m);
    for (const m of mainComponents) map.set(`${m.type}::${m.fullName}`, m);
    for (const m of metadataItems) {
      const k = `${m.type}::${m.fullName}`;
      if (!map.has(k)) map.set(k, m);
    }
    return Array.from(map.values());
  }, [tab, metadataItems, mainComponents, customDestructiveList]);

  const metadataTypes = useMemo(() => {
    const set = new Set(activeSourceList.map((m) => m.type));
    return ['ALL', ...Array.from(set).sort()];
  }, [activeSourceList]);

  const filtered = useMemo(() => {
    return activeSourceList.filter((m) => {
      if (typeFilter !== 'ALL' && m.type !== typeFilter) return false;
      if (!search.trim()) return true;
      const q = search.toLowerCase();
      return m.fullName.toLowerCase().includes(q) || m.type.toLowerCase().includes(q);
    });
  }, [activeSourceList, typeFilter, search]);

  const toggleItem = (item: MetadataItem) => {
    const key = `${item.type}::${item.fullName}`;
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const addCustomDestructive = () => {
    const name = customDelName.trim();
    const type = customDelType.trim();
    if (!name || !type) return;
    const item: MetadataItem = { type, fullName: name, fileName: 'Manual Entry', lastModifiedByName: 'Manual' };
    setCustomDestructiveList((prev) => [item, ...prev]);
    setSelectedKeys((prev) => new Set(prev).add(`${type}::${name}`));
    setCustomDelName('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      if (tab === 'ORG') {
        const retrieveComponents = Array.from(selectedKeys).map((k) => {
          const [type, ...rest] = k.split('::');
          return { type, fullName: rest.join('::') };
        });
        if (retrieveComponents.length === 0) {
          throw new Error('Select at least one metadata component from the Odapoc Metadata Grid.');
        }
        const { jobId } = await api.commitUserStory(story.id, {
          commitMessage,
          retrieveComponents,
        });
        onCommitted(jobId);
      } else if (tab === 'DESTRUCTIVE') {
        const destructiveComponents = Array.from(selectedKeys).map((k) => {
          const [type, ...rest] = k.split('::');
          return { type, fullName: rest.join('::') };
        });
        if (destructiveComponents.length === 0) {
          throw new Error('Select or add at least one component to delete.');
        }
        const { jobId } = await api.commitUserStory(story.id, {
          commitMessage: commitMessage || `Destructive delete ${destructiveComponents.map((d) => d.fullName).join(', ')}`,
          destructiveComponents,
        });
        onCommitted(jobId);
      } else {
        const fileChanges: {
          filePath: string;
          content?: string;
          action: 'ADD' | 'MODIFY' | 'DELETE';
        }[] = [{ filePath, content: action === 'DELETE' ? undefined : fileContent, action }];

        if (action === 'ADD' && filePath.endsWith('.cls')) {
          fileChanges.push({
            filePath: `${filePath}-meta.xml`,
            action: 'ADD',
            content: `<?xml version="1.0" encoding="UTF-8"?>\n<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata">\n    <apiVersion>62.0</apiVersion>\n    <status>Active</status>\n</ApexClass>\n`,
          });
        }

        const { jobId } = await api.commitUserStory(story.id, {
          commitMessage,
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

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#032D60]/40 p-4 backdrop-blur-[1px]">
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-lg border border-[#DDDBDA] bg-white shadow-2xl">
        {/* SLDS Modal Header */}
        <div className="flex items-center justify-between border-b border-[#E5E5E5] bg-[#F3F3F3] px-5 py-3.5">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded bg-[#0176D3] text-white">
              <UploadCloud className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-base font-bold text-[#181818]">
                Commit Changes — {story.story_key}
              </h2>
              <p className="text-xs text-[#706E6B]">
                Environment: <strong>{env?.name}</strong> • Git Branch:{' '}
                <code className="font-mono text-[#014486]">{story.feature_branch}</code> (from <code className="font-mono">main</code>)
              </p>
            </div>
          </div>
          <button onClick={onClose} className="rounded p-1.5 text-[#706E6B] hover:bg-[#E5E5E5] hover:text-[#181818]">
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          {/* SLDS Tabs */}
          <div className="flex border-b border-[#E5E5E5] bg-white px-5">
            <button
              type="button"
              onClick={() => {
                setTab('ORG');
                setSelectedKeys(new Set());
              }}
              className={`flex items-center gap-1.5 border-b-2 px-4 py-3 text-xs font-semibold ${
                tab === 'ORG'
                  ? 'border-[#0176D3] text-[#0176D3]'
                  : 'border-transparent text-[#706E6B] hover:text-[#181818]'
              }`}
            >
              <CloudDownload className="h-4 w-4" /> Metadata Grid (Add / Modify)
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('DESTRUCTIVE');
                setSelectedKeys(new Set());
              }}
              className={`flex items-center gap-1.5 border-b-2 px-4 py-3 text-xs font-semibold ${
                tab === 'DESTRUCTIVE'
                  ? 'border-[#BA0517] text-[#BA0517]'
                  : 'border-transparent text-[#706E6B] hover:text-[#181818]'
              }`}
            >
              <Trash2 className="h-4 w-4" /> Destructive Changes (Delete)
            </button>
            <button
              type="button"
              onClick={() => setTab('FILE')}
              className={`flex items-center gap-1.5 border-b-2 px-4 py-3 text-xs font-semibold ${
                tab === 'FILE'
                  ? 'border-[#0176D3] text-[#0176D3]'
                  : 'border-transparent text-[#706E6B] hover:text-[#181818]'
              }`}
            >
              <FileCode2 className="h-4 w-4" /> Direct SFDX File
            </button>
          </div>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="min-w-[260px] flex-1">
                <label className="mb-1 block text-xs font-semibold text-[#444444]">Commit Message</label>
                <input
                  value={commitMessage}
                  onChange={(e) => setCommitMessage(e.target.value)}
                  required
                  className="w-full rounded border border-[#DDDBDA] bg-white px-3 py-2 text-xs text-[#181818] focus:border-[#0176D3] focus:outline-none"
                />
              </div>
              {tab !== 'FILE' && (
                <div
                  className={`flex items-center gap-2 rounded border px-3 py-2 text-xs font-semibold ${
                    tab === 'DESTRUCTIVE'
                      ? 'border-[#BA0517]/30 bg-[#FEDED8] text-[#BA0517]'
                      : 'border-[#0176D3]/30 bg-[#EEF4FF] text-[#014486]'
                  }`}
                >
                  {tab === 'DESTRUCTIVE' ? 'Components to Delete:' : 'Selected Components:'}{' '}
                  <span
                    className={`rounded px-1.5 py-0.5 text-white ${
                      tab === 'DESTRUCTIVE' ? 'bg-[#BA0517]' : 'bg-[#0176D3]'
                    }`}
                  >
                    {selectedKeys.size}
                  </span>
                  {selectedKeys.size > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedKeys(new Set())}
                      className="ml-1 text-[11px] font-medium underline"
                    >
                      Clear
                    </button>
                  )}
                </div>
              )}
            </div>

            {tab !== 'FILE' ? (
              <div className="space-y-3">
                {tab === 'ORG' && env?.org_auth_method === 'DEMO' && (
                  <div className="rounded border border-[#FE9339]/50 bg-[#FEF0DF] p-3 text-xs text-[#704300]">
                    <strong>{env.name}</strong> is linked to a Demo Org. Link a real Salesforce Credential on the Pipeline card to retrieve live metadata, or use <strong>Direct SFDX File</strong>.
                  </div>
                )}

                {tab === 'DESTRUCTIVE' && (
                  <div className="space-y-2 rounded border border-[#BA0517]/30 bg-[#FEDED8]/40 p-3">
                    <div className="text-xs font-semibold text-[#BA0517]">
                      Odapoc Destructive Changes — Select components below (from Git <code className="font-mono">main</code> or Org) OR enter any component manually to delete it from the target org via <code className="font-mono">destructiveChangesPost.xml</code>:
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <select
                        value={customDelType}
                        onChange={(e) => setCustomDelType(e.target.value)}
                        className="rounded border border-[#DDDBDA] bg-white px-2.5 py-1.5 text-xs text-[#181818]"
                      >
                        <option value="CustomField">CustomField</option>
                        <option value="ApexClass">ApexClass</option>
                        <option value="ApexTrigger">ApexTrigger</option>
                        <option value="Flow">Flow</option>
                        <option value="CustomObject">CustomObject</option>
                        <option value="PermissionSet">PermissionSet</option>
                        <option value="ValidationRule">ValidationRule</option>
                        <option value="Layout">Layout</option>
                      </select>
                      <input
                        value={customDelName}
                        onChange={(e) => setCustomDelName(e.target.value)}
                        placeholder="API Name (e.g. Asset.Test__c)"
                        className="min-w-[200px] flex-1 rounded border border-[#DDDBDA] bg-white px-3 py-1.5 font-mono text-xs text-[#181818]"
                      />
                      <button
                        type="button"
                        onClick={addCustomDestructive}
                        className="inline-flex items-center gap-1 rounded bg-[#BA0517] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#8E030F]"
                      >
                        <Plus className="h-3.5 w-3.5" /> Add to Delete List
                      </button>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  <div className="relative sm:col-span-2">
                    <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-[#706E6B]" />
                    <input
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Search metadata API name (e.g. Asset.Test__c)..."
                      className="w-full rounded border border-[#DDDBDA] bg-white py-2 pl-8 pr-3 text-xs text-[#181818] focus:border-[#0176D3] focus:outline-none"
                    />
                  </div>
                  <div className="relative">
                    <Filter className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-[#706E6B]" />
                    <select
                      value={typeFilter}
                      onChange={(e) => setTypeFilter(e.target.value)}
                      className="w-full rounded border border-[#DDDBDA] bg-white py-2 pl-8 pr-3 text-xs text-[#181818] focus:border-[#0176D3] focus:outline-none"
                    >
                      {metadataTypes.map((t) => (
                        <option key={t} value={t}>
                          {t === 'ALL' ? `All Types (${activeSourceList.length})` : t}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {metaError && <div className="text-xs text-[#BA0517]">{metaError}</div>}

                <div className="max-h-60 overflow-y-auto rounded border border-[#DDDBDA] bg-white">
                  {loadingMeta ? (
                    <div className="p-6 text-center text-xs text-[#706E6B]">Loading metadata index...</div>
                  ) : filtered.length === 0 ? (
                    <div className="p-6 text-center text-xs text-[#706E6B]">No matching metadata components found.</div>
                  ) : (
                    <table className="w-full text-left text-xs">
                      <thead className="sticky top-0 border-b border-[#DDDBDA] bg-[#F3F3F3] text-[#444444]">
                        <tr>
                          <th className="w-9 p-2.5"></th>
                          <th className="p-2.5 font-semibold">Type</th>
                          <th className="p-2.5 font-semibold">Component Name</th>
                          <th className="p-2.5 font-semibold">Source</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E5E5E5]">
                        {filtered.slice(0, 300).map((item) => {
                          const key = `${item.type}::${item.fullName}`;
                          const checked = selectedKeys.has(key);
                          return (
                            <tr
                              key={key}
                              onClick={() => toggleItem(item)}
                              className={`cursor-pointer transition ${
                                checked
                                  ? tab === 'DESTRUCTIVE'
                                    ? 'bg-[#FEDED8]/50'
                                    : 'bg-[#EEF4FF]'
                                  : 'hover:bg-[#F3F3F3]/60'
                              }`}
                            >
                              <td className="p-2.5">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => {}}
                                  className="rounded border-[#DDDBDA]"
                                />
                              </td>
                              <td className="p-2.5 font-mono text-[#014486]">{item.type}</td>
                              <td className="p-2.5 font-medium text-[#181818]">{item.fullName}</td>
                              <td className="p-2.5 text-[#706E6B]">{item.lastModifiedByName || 'Org'}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="grid grid-cols-3 gap-3">
                  <div className="col-span-2">
                    <label className="mb-1 block text-xs font-semibold text-[#444444]">SFDX File Path</label>
                    <input
                      value={filePath}
                      onChange={(e) => setFilePath(e.target.value)}
                      required
                      className="w-full rounded border border-[#DDDBDA] bg-white px-3 py-2 font-mono text-xs text-[#181818] focus:border-[#0176D3] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#444444]">Git Operation</label>
                    <select
                      value={action}
                      onChange={(e) => setAction(e.target.value as 'ADD' | 'MODIFY' | 'DELETE')}
                      className="w-full rounded border border-[#DDDBDA] bg-white px-3 py-2 text-xs text-[#181818] focus:border-[#0176D3] focus:outline-none"
                    >
                      <option value="ADD">Add / Create</option>
                      <option value="MODIFY">Modify</option>
                      <option value="DELETE">Delete File in Git</option>
                    </select>
                  </div>
                </div>

                {action === 'DELETE' ? (
                  <div className="flex items-center gap-2 rounded border border-[#BA0517]/30 bg-[#FEDED8] p-3 text-xs text-[#BA0517]">
                    <Trash2 className="h-4 w-4 shrink-0" />
                    Deletes an existing standalone file in Git. To delete a Salesforce field like <code className="font-mono font-bold">Asset.Test__c</code>, use the <strong>Destructive Changes (Delete)</strong> tab!
                  </div>
                ) : (
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#444444]">Source Content</label>
                    <textarea
                      rows={8}
                      value={fileContent}
                      onChange={(e) => setFileContent(e.target.value)}
                      className="w-full rounded border border-[#DDDBDA] bg-[#FAFAFA] p-3 font-mono text-xs text-[#181818] focus:border-[#0176D3] focus:outline-none"
                    />
                  </div>
                )}
              </div>
            )}

            {error && (
              <div className="rounded border border-[#BA0517]/30 bg-[#FEDED8] p-3 text-xs font-medium text-[#BA0517]">
                {error}
              </div>
            )}
          </div>

          <div className="flex items-center justify-end gap-2.5 border-t border-[#E5E5E5] bg-[#F3F3F3] px-5 py-3">
            <button
              type="button"
              onClick={onClose}
              className="rounded border border-[#DDDBDA] bg-white px-4 py-2 text-xs font-semibold text-[#444444] hover:bg-[#FAFAFA]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || (tab === 'ORG' && env?.org_auth_method === 'DEMO')}
              className={`rounded px-4 py-2 text-xs font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50 ${
                tab === 'DESTRUCTIVE'
                  ? 'bg-[#BA0517] hover:bg-[#8E030F]'
                  : 'bg-[#0176D3] hover:bg-[#014486]'
              }`}
            >
              {submitting
                ? 'Committing to Git...'
                : tab === 'DESTRUCTIVE'
                  ? 'Commit Destructive Delete'
                  : 'Commit Changes'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
