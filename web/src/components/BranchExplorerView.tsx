import React, { useEffect, useMemo, useState } from 'react';
import { Editor } from '@monaco-editor/react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  Copy,
  ExternalLink,
  FileCode2,
  FileText,
  Folder,
  FolderGit2,
  FolderOpen,
  GitBranch,
  GitCommit,
  Moon,
  RefreshCw,
  Search,
  Sun,
} from 'lucide-react';
import { api } from '../api';
import { GitBranchInfo, MetadataItem, Org, Pipeline } from '../types';
import { getRemoteBranchUrl } from '../utils/gitLinks';

interface BranchExplorerViewProps {
  pipeline: Pipeline;
  branches: GitBranchInfo[];
  orgs?: Org[];
  initialBranch?: string | null;
  onSelectBranch?: (branch: string) => void;
}

interface TreeEntry {
  path: string;
  meta?: MetadataItem;
}

interface TreeNode {
  name: string;
  path: string;
  isDir: boolean;
  meta?: MetadataItem;
  children: TreeNode[];
}

function metadataToSfdxPath(item: MetadataItem): string {
  const base = 'force-app/main/default';
  switch (item.type) {
    case 'CustomField': {
      const dotIdx = item.fullName.indexOf('.');
      if (dotIdx > 0) {
        const obj = item.fullName.slice(0, dotIdx);
        const fld = item.fullName.slice(dotIdx + 1);
        return `${base}/objects/${obj}/fields/${fld}.field-meta.xml`;
      }
      return `${base}/objects/${item.fullName}.field-meta.xml`;
    }
    case 'CustomObject':
      return `${base}/objects/${item.fullName}/${item.fullName}.object-meta.xml`;
    case 'ValidationRule': {
      const dotIdx = item.fullName.indexOf('.');
      if (dotIdx > 0) {
        const obj = item.fullName.slice(0, dotIdx);
        const rule = item.fullName.slice(dotIdx + 1);
        return `${base}/objects/${obj}/validationRules/${rule}.validationRule-meta.xml`;
      }
      return `${base}/objects/${item.fullName}.validationRule-meta.xml`;
    }
    case 'ApexClass':
      return `${base}/classes/${item.fullName}.cls`;
    case 'ApexTrigger':
      return `${base}/triggers/${item.fullName}.trigger`;
    case 'Flow':
      return `${base}/flows/${item.fullName}.flow-meta.xml`;
    case 'Layout':
      return `${base}/layouts/${item.fullName}.layout-meta.xml`;
    case 'PermissionSet':
      return `${base}/permissionsets/${item.fullName}.permissionset-meta.xml`;
    case 'Profile':
      return `${base}/profiles/${item.fullName}.profile-meta.xml`;
    case 'FlexiPage':
      return `${base}/flexipages/${item.fullName}.flexipage-meta.xml`;
    case 'CustomLabels':
      return `${base}/labels/${item.fullName}.labels-meta.xml`;
    case 'LightningComponentBundle':
      return `${base}/lwc/${item.fullName}/${item.fullName}.js`;
    default: {
      const clean = (item.fileName || `${item.type}/${item.fullName}`).replace(/^force-app\/main\/default\//, '');
      return `${base}/${clean}`;
    }
  }
}

function buildFileTree(entries: TreeEntry[]): TreeNode[] {
  const root: Map<string, TreeNode> = new Map();

  const ensureDir = (
    map: Map<string, TreeNode>,
    name: string,
    fullPath: string,
  ): TreeNode => {
    let node = map.get(name);
    if (!node) {
      node = { name, path: fullPath, isDir: true, children: [] };
      map.set(name, node);
    }
    return node;
  };

  const nodeChildMaps = new WeakMap<TreeNode, Map<string, TreeNode>>();

  for (const entry of entries) {
    const parts = entry.path.split('/').filter(Boolean);
    if (parts.length === 0) continue;

    let currentMap = root;
    let accPath = '';
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      accPath = accPath ? `${accPath}/${part}` : part;
      const isLeaf = i === parts.length - 1;
      if (isLeaf) {
        if (!currentMap.has(part)) {
          currentMap.set(part, {
            name: part,
            path: entry.path,
            isDir: false,
            meta: entry.meta,
            children: [],
          });
        }
      } else {
        const dirNode = ensureDir(currentMap, part, accPath);
        let subMap = nodeChildMaps.get(dirNode);
        if (!subMap) {
          subMap = new Map();
          nodeChildMaps.set(dirNode, subMap);
        }
        currentMap = subMap;
      }
    }
  }

  const finalize = (map: Map<string, TreeNode>): TreeNode[] => {
    const list = Array.from(map.values()).map((n) => {
      if (n.isDir) {
        const subMap = nodeChildMaps.get(n);
        n.children = subMap ? finalize(subMap) : [];
      }
      return n;
    });
    return list.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  };

  return finalize(root);
}

function collectAllDirPaths(nodes: TreeNode[]): string[] {
  const dirs: string[] = [];
  const walk = (list: TreeNode[]) => {
    for (const n of list) {
      if (n.isDir) {
        dirs.push(n.path);
        walk(n.children);
      }
    }
  };
  walk(nodes);
  return dirs;
}

function getDefaultExpandedDirs(nodes: TreeNode[]): Set<string> {
  const dirs = new Set<string>();
  const autoExpandPrefixes = [
    'force-app',
    'force-app/main',
    'force-app/main/default',
    'force-app/main/default/objects',
    'force-app/main/default/classes',
  ];
  for (const p of autoExpandPrefixes) dirs.add(p);

  // Also expand single-child object/fields folders if tree is modest
  const walk = (list: TreeNode[], depth: number) => {
    for (const n of list) {
      if (n.isDir && (depth <= 3 || n.name === 'fields' || n.children.length <= 4)) {
        dirs.add(n.path);
        if (depth < 6) walk(n.children, depth + 1);
      }
    }
  };
  walk(nodes, 0);
  return dirs;
}

function getEditorLang(filePath: string | null): string {
  if (!filePath) return 'xml';
  if (filePath.endsWith('.xml') || filePath.endsWith('.object') || filePath.endsWith('.layout')) return 'xml';
  if (filePath.endsWith('.js') || filePath.endsWith('.ts')) return 'javascript';
  if (filePath.endsWith('.json')) return 'json';
  if (filePath.endsWith('.md')) return 'markdown';
  if (filePath.endsWith('.css')) return 'css';
  if (filePath.endsWith('.html')) return 'html';
  return 'apex';
}

export const BranchExplorerView: React.FC<BranchExplorerViewProps> = ({
  pipeline,
  branches,
  orgs = [],
  initialBranch,
  onSelectBranch,
}) => {
  const [selectedBranch, setSelectedBranch] = useState<string>(
    initialBranch || pipeline.environments[0]?.git_branch || pipeline.main_branch,
  );
  const [selectedDirectOrgId, setSelectedDirectOrgId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'GIT_FILES' | 'ORG_METADATA'>('GIT_FILES');
  const [editorTheme, setEditorTheme] = useState<'vs-dark' | 'vs'>('vs-dark');

  // Git branch state
  const [files, setFiles] = useState<string[]>([]);
  const [commits, setCommits] = useState<{ sha: string; author: string; date: string; message: string }[]>([]);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null);
  const [fileContent, setFileContent] = useState<string>('');
  const [loadingTree, setLoadingTree] = useState(false);
  const [loadingFile, setLoadingFile] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const [search, setSearch] = useState('');
  const [showCommits, setShowCommits] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);

  // Expanded folders
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set());

  // Live Org metadata state
  const [orgMetadata, setOrgMetadata] = useState<MetadataItem[]>([]);
  const [loadingOrgMeta, setLoadingOrgMeta] = useState(false);
  const [orgTypeFilter, setOrgTypeFilter] = useState('ALL');
  const [selectedOrgItem, setSelectedOrgItem] = useState<MetadataItem | null>(null);
  const [orgRetrievedFiles, setOrgRetrievedFiles] = useState<{ path: string; content: string }[]>([]);
  const [activeOrgSubFileIdx, setActiveOrgSubFileIdx] = useState(0);
  const [loadingOrgFile, setLoadingOrgFile] = useState(false);
  const [orgFileError, setOrgFileError] = useState<string | null>(null);

  useEffect(() => {
    if (initialBranch) {
      setSelectedBranch(initialBranch);
      setSelectedDirectOrgId(null);
      setViewMode('GIT_FILES');
    }
  }, [initialBranch]);

  const matchedEnv = useMemo(
    () => pipeline.environments.find((e) => e.git_branch === selectedBranch),
    [pipeline.environments, selectedBranch],
  );

  const activeOrgId = selectedDirectOrgId || matchedEnv?.org_id || null;
  const activeOrg = useMemo(
    () => orgs.find((o) => o.id === activeOrgId) || null,
    [orgs, activeOrgId],
  );

  // Load Git branch tree & commits
  useEffect(() => {
    if (!selectedBranch || selectedDirectOrgId) return;
    setLoadingTree(true);
    setSelectedFile(null);
    setSelectedFolder(null);
    setFileContent('');
    setNotFound(false);
    api
      .getBranchTree(pipeline.id, selectedBranch)
      .then((res) => {
        const treeFiles = res.files || [];
        setFiles(treeFiles);
        setCommits(res.commits || []);
        setNotFound(Boolean(res.notFound));

        const entries: TreeEntry[] = treeFiles.map((p) => ({ path: p }));
        const tree = buildFileTree(entries);
        setExpandedDirs(getDefaultExpandedDirs(tree));

        const preferredFile =
          treeFiles.find((f) => f.includes('.field-meta.xml')) ||
          treeFiles.find((f) => f.startsWith('force-app/')) ||
          treeFiles[0] ||
          null;
        if (preferredFile) {
          setSelectedFile(preferredFile);
        }
      })
      .catch(() => {})
      .finally(() => setLoadingTree(false));
  }, [pipeline.id, selectedBranch, selectedDirectOrgId]);

  // Load selected Git file content
  useEffect(() => {
    if (viewMode !== 'GIT_FILES' || !selectedFile || !selectedBranch || selectedFolder) return;
    setLoadingFile(true);
    api
      .getBranchFile(pipeline.id, selectedBranch, selectedFile)
      .then((res) => setFileContent(res.content))
      .catch(() => setFileContent('// Unable to load file content'))
      .finally(() => setLoadingFile(false));
  }, [viewMode, pipeline.id, selectedBranch, selectedFile, selectedFolder]);

  // Load Live Org metadata list
  useEffect(() => {
    if (viewMode !== 'ORG_METADATA' || !activeOrgId) return;
    setLoadingOrgMeta(true);
    setSelectedOrgItem(null);
    setOrgRetrievedFiles([]);
    setSelectedFolder(null);
    setOrgFileError(null);
    api
      .getOrgMetadata(activeOrgId, pipeline.id)
      .then((items) => {
        setOrgMetadata(items);
        const entries: TreeEntry[] = items.map((m) => ({
          path: metadataToSfdxPath(m),
          meta: m,
        }));
        setExpandedDirs(getDefaultExpandedDirs(buildFileTree(entries)));
        const defaultItem =
          items.find((m) => m.type === 'CustomField' && m.fullName.includes('__c')) ||
          items.find((m) => m.type === 'ApexClass') ||
          items[0] ||
          null;
        if (defaultItem) {
          setSelectedOrgItem(defaultItem);
        }
      })
      .catch(() => setOrgMetadata([]))
      .finally(() => setLoadingOrgMeta(false));
  }, [viewMode, activeOrgId, pipeline.id]);

  // Load clicked Live Org component XML / source file
  useEffect(() => {
    if (viewMode !== 'ORG_METADATA' || !activeOrgId || !selectedOrgItem || selectedFolder) return;
    setLoadingOrgFile(true);
    setOrgFileError(null);
    setActiveOrgSubFileIdx(0);
    api
      .getOrgMetadataFile(activeOrgId, selectedOrgItem.type, selectedOrgItem.fullName, pipeline.id)
      .then((res) => {
        setOrgRetrievedFiles(res.files || []);
      })
      .catch((err) => {
        setOrgRetrievedFiles([]);
        setOrgFileError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => setLoadingOrgFile(false));
  }, [viewMode, activeOrgId, selectedOrgItem, pipeline.id, selectedFolder]);

  const envBranchSet = new Set(pipeline.environments.map((e) => e.git_branch));
  const featureBranches = branches.filter((b) => b.branch.startsWith('feature/'));
  const promoBranches = branches.filter(
    (b) => b.branch.startsWith('promotion/') || b.branch.startsWith('back-promo/'),
  );
  const otherBranches = branches.filter(
    (b) =>
      !envBranchSet.has(b.branch) &&
      !b.branch.startsWith('feature/') &&
      !b.branch.startsWith('promotion/') &&
      !b.branch.startsWith('back-promo/'),
  );

  const filteredTreeEntries: TreeEntry[] = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (viewMode === 'GIT_FILES') {
      return files
        .filter((f) => !q || f.toLowerCase().includes(q))
        .map((p) => ({ path: p }));
    }
    return orgMetadata
      .filter((m) => {
        if (orgTypeFilter !== 'ALL' && m.type !== orgTypeFilter) return false;
        const sfdxPath = metadataToSfdxPath(m);
        if (!q) return true;
        return (
          sfdxPath.toLowerCase().includes(q) ||
          m.fullName.toLowerCase().includes(q) ||
          m.type.toLowerCase().includes(q)
        );
      })
      .map((m) => ({ path: metadataToSfdxPath(m), meta: m }));
  }, [viewMode, files, orgMetadata, orgTypeFilter, search]);

  const fileTree = useMemo(() => buildFileTree(filteredTreeEntries), [filteredTreeEntries]);

  // Auto-expand matching folders while searching or filtering org types
  useEffect(() => {
    if (search.trim() || (viewMode === 'ORG_METADATA' && orgTypeFilter !== 'ALL')) {
      setExpandedDirs(new Set(collectAllDirPaths(fileTree)));
    }
  }, [search, viewMode, orgTypeFilter, fileTree]);

  const orgTypes = useMemo(
    () => ['ALL', ...Array.from(new Set(orgMetadata.map((m) => m.type))).sort()],
    [orgMetadata],
  );

  const activeOrgSubFile = orgRetrievedFiles[activeOrgSubFileIdx] || null;
  const activeDisplayPath =
    selectedFolder ||
    (viewMode === 'GIT_FILES'
      ? selectedFile
      : activeOrgSubFile?.path || (selectedOrgItem ? metadataToSfdxPath(selectedOrgItem) : null));

  const folderChildren: TreeNode[] = useMemo(() => {
    if (!selectedFolder) return [];
    const findNode = (nodes: TreeNode[], target: string): TreeNode | null => {
      for (const n of nodes) {
        if (n.path === target) return n;
        if (n.isDir) {
          const hit = findNode(n.children, target);
          if (hit) return hit;
        }
      }
      return null;
    };
    return findNode(fileTree, selectedFolder)?.children || [];
  }, [fileTree, selectedFolder]);

  const remoteUrl = !selectedDirectOrgId
    ? getRemoteBranchUrl(pipeline.git_repo_url, pipeline.git_provider, selectedBranch)
    : null;
  const providerLabel =
    pipeline.git_provider === 'AZURE'
      ? 'Azure Repos'
      : pipeline.git_provider === 'GITLAB'
        ? 'GitLab'
        : pipeline.git_provider === 'BITBUCKET'
          ? 'Bitbucket'
          : 'GitHub';

  const toggleDir = (dirPath: string) => {
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) next.delete(dirPath);
      else next.add(dirPath);
      return next;
    });
  };

  const handleCopyPath = () => {
    if (!activeDisplayPath) return;
    navigator.clipboard.writeText(activeDisplayPath).then(() => {
      setCopiedPath(true);
      setTimeout(() => setCopiedPath(false), 1500);
    });
  };

  const renderTree = (nodes: TreeNode[], depth = 0): React.ReactNode => {
    return nodes.map((node) => {
      if (node.isDir) {
        const isOpen = expandedDirs.has(node.path);
        const isSelectedDir = selectedFolder === node.path;
        return (
          <div key={node.path}>
            <button
              type="button"
              onClick={() => {
                toggleDir(node.path);
                setSelectedFolder(node.path);
              }}
              style={{ paddingLeft: `${depth * 14 + 8}px` }}
              className={`flex w-full items-center gap-1.5 py-1 pr-2 text-left text-[12px] transition ${
                isSelectedDir
                  ? editorTheme === 'vs-dark'
                    ? 'bg-[#094771] text-white'
                    : 'bg-[#EEF4FF] font-semibold text-[#014486]'
                  : editorTheme === 'vs-dark'
                    ? 'text-[#CCCCCC] hover:bg-[#2A2D2E]'
                    : 'text-[#181818] hover:bg-[#F3F3F3]'
              }`}
            >
              {isOpen ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-75" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-75" />
              )}
              {isOpen ? (
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[#DC9656]" />
              ) : (
                <Folder className="h-3.5 w-3.5 shrink-0 text-[#DC9656]" />
              )}
              <span className="truncate font-mono">{node.name}</span>
              <span className="ml-auto text-[10px] opacity-50">{node.children.length}</span>
            </button>
            {isOpen && <div>{renderTree(node.children, depth + 1)}</div>}
          </div>
        );
      }

      const isActive =
        !selectedFolder &&
        (viewMode === 'GIT_FILES'
          ? selectedFile === node.path
          : Boolean(node.meta && selectedOrgItem && node.meta.type === selectedOrgItem.type && node.meta.fullName === selectedOrgItem.fullName));

      const isField = node.name.endsWith('.field-meta.xml');
      const isApex = node.name.endsWith('.cls') || node.name.endsWith('.trigger');

      return (
        <button
          key={`${node.path}:${node.meta?.fullName || ''}`}
          type="button"
          onClick={() => {
            setSelectedFolder(null);
            if (viewMode === 'GIT_FILES') {
              setSelectedFile(node.path);
            } else if (node.meta) {
              setSelectedOrgItem(node.meta);
            }
          }}
          style={{ paddingLeft: `${depth * 14 + 24}px` }}
          className={`flex w-full items-center gap-1.5 py-1 pr-2 text-left text-[12px] transition ${
            isActive
              ? editorTheme === 'vs-dark'
                ? 'bg-[#094771] font-semibold text-white'
                : 'bg-[#EEF4FF] font-semibold text-[#014486]'
              : editorTheme === 'vs-dark'
                ? 'text-[#CCCCCC] hover:bg-[#2A2D2E]'
                : 'text-[#181818] hover:bg-[#F3F3F3]'
          }`}
        >
          {isField || isApex ? (
            <FileCode2
              className={`h-3.5 w-3.5 shrink-0 ${
                isField ? 'text-[#4FC1FF]' : 'text-[#E5C07B]'
              }`}
            />
          ) : (
            <FileText className="h-3.5 w-3.5 shrink-0 text-[#8B949E]" />
          )}
          <span className="truncate font-mono">{node.name}</span>
        </button>
      );
    });
  };

  const pickerValue = selectedDirectOrgId ? `org:${selectedDirectOrgId}` : selectedBranch;

  const editorCode =
    viewMode === 'GIT_FILES'
      ? fileContent
      : activeOrgSubFile
        ? activeOrgSubFile.content
        : loadingOrgFile
          ? '// Retrieving live metadata XML from Salesforce Org...'
          : orgFileError
            ? `// Error retrieving metadata: ${orgFileError}`
            : '// Select a file in the Explorer tree to inspect its Salesforce XML / code.';

  const breadcrumbParts = (activeDisplayPath || '').split('/').filter(Boolean);

  return (
    <div className="space-y-3">
      {/* Top Bar: Branch / Environment / Org Selector */}
      <div className="rounded-lg border border-[#DDDBDA] bg-white p-3.5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-md bg-[#0176D3] text-white">
              <FolderGit2 className="h-5 w-5" />
            </div>
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#706E6B]">
                Odapoc VS Code & Azure Repos Explorer
              </div>
              <h2 className="text-sm font-bold text-[#181818]">
                {viewMode === 'ORG_METADATA' && activeOrg
                  ? `Live Org Metadata — ${activeOrg.name} (${activeOrg.username || activeOrg.org_type})`
                  : `Git Repository — ${selectedBranch}`}
              </h2>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5">
              <GitBranch className="h-4 w-4 text-[#0176D3]" />
              <select
                value={pickerValue}
                onChange={(e) => {
                  const val = e.target.value;
                  setSelectedFolder(null);
                  if (val.startsWith('org:')) {
                    const orgId = val.slice(4);
                    setSelectedDirectOrgId(orgId);
                    setViewMode('ORG_METADATA');
                  } else {
                    setSelectedDirectOrgId(null);
                    setSelectedBranch(val);
                    setViewMode('GIT_FILES');
                    onSelectBranch?.(val);
                  }
                }}
                className="max-w-xs rounded border border-[#DDDBDA] bg-white px-2.5 py-1.5 font-mono text-xs font-semibold text-[#181818] focus:border-[#0176D3] focus:outline-none"
              >
                <optgroup label="Pipeline Environments">
                  {pipeline.environments.map((env) => (
                    <option key={env.id} value={env.git_branch}>
                      {env.name} ({env.git_branch}) {env.org_name ? `• ${env.org_name}` : ''}
                    </option>
                  ))}
                </optgroup>
                {orgs.length > 0 && (
                  <optgroup label="Inspect Live Salesforce Org Files">
                    {orgs.map((o) => (
                      <option key={o.id} value={`org:${o.id}`}>
                        Org: {o.name} ({o.username || o.auth_method})
                      </option>
                    ))}
                  </optgroup>
                )}
                {featureBranches.length > 0 && (
                  <optgroup label="User Story Feature Branches">
                    {featureBranches.map((b) => (
                      <option key={b.branch} value={b.branch}>
                        {b.branch}
                      </option>
                    ))}
                  </optgroup>
                )}
                {promoBranches.length > 0 && (
                  <optgroup label="Promotion / Back-Promotion Branches">
                    {promoBranches.map((b) => (
                      <option key={b.branch} value={b.branch}>
                        {b.branch}
                      </option>
                    ))}
                  </optgroup>
                )}
                {otherBranches.length > 0 && (
                  <optgroup label="Other Branches">
                    {otherBranches.map((b) => (
                      <option key={b.branch} value={b.branch}>
                        {b.branch}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            </div>

            {activeOrgId && !selectedDirectOrgId && (
              <div className="flex rounded border border-[#DDDBDA] bg-[#F3F3F3] p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setViewMode('GIT_FILES');
                    setSelectedFolder(null);
                  }}
                  className={`rounded px-2.5 py-1 font-semibold ${
                    viewMode === 'GIT_FILES' ? 'bg-white text-[#0176D3] shadow-2xs' : 'text-[#444444]'
                  }`}
                >
                  Git Branch Files ({files.length})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setViewMode('ORG_METADATA');
                    setSelectedFolder(null);
                  }}
                  className={`inline-flex items-center gap-1 rounded px-2.5 py-1 font-semibold ${
                    viewMode === 'ORG_METADATA' ? 'bg-white text-[#0176D3] shadow-2xs' : 'text-[#444444]'
                  }`}
                >
                  <Cloud className="h-3.5 w-3.5" /> Live Org Files
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={() => setEditorTheme((t) => (t === 'vs-dark' ? 'vs' : 'vs-dark'))}
              title="Toggle VS Code Dark / Light Theme"
              className="inline-flex items-center gap-1 rounded border border-[#DDDBDA] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#444444] hover:bg-[#F3F3F3]"
            >
              {editorTheme === 'vs-dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              {editorTheme === 'vs-dark' ? 'Light' : 'VS Dark'}
            </button>

            {viewMode === 'GIT_FILES' && commits.length > 0 && (
              <button
                type="button"
                onClick={() => setShowCommits((v) => !v)}
                className={`inline-flex items-center gap-1 rounded border px-2.5 py-1.5 text-xs font-semibold ${
                  showCommits
                    ? 'border-[#0176D3] bg-[#EEF4FF] text-[#014486]'
                    : 'border-[#DDDBDA] bg-white text-[#444444] hover:bg-[#F3F3F3]'
                }`}
              >
                <GitCommit className="h-3.5 w-3.5" /> Commits ({commits.length})
              </button>
            )}

            {viewMode === 'ORG_METADATA' && activeOrgId && (
              <button
                type="button"
                onClick={() => {
                  setLoadingOrgMeta(true);
                  api
                    .getOrgMetadata(activeOrgId, pipeline.id, true)
                    .then(setOrgMetadata)
                    .finally(() => setLoadingOrgMeta(false));
                }}
                className="inline-flex items-center gap-1 rounded border border-[#DDDBDA] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#444444] hover:bg-[#F3F3F3]"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingOrgMeta ? 'animate-spin' : ''}`} /> Refresh Org
              </button>
            )}

            {remoteUrl && (
              <a
                href={remoteUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded bg-[#0176D3] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#014486]"
              >
                Open in {providerLabel} <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
          </div>
        </div>

        {showCommits && viewMode === 'GIT_FILES' && (
          <div className="mt-3 max-h-40 divide-y divide-[#E5E5E5] overflow-y-auto rounded border border-[#E5E5E5] bg-[#FAFAFA] px-3 text-xs">
            {commits.map((c) => (
              <div key={c.sha} className="flex items-center justify-between gap-2 py-1.5">
                <div className="min-w-0 truncate">
                  <span className="font-semibold text-[#181818]">{c.message}</span>
                  <span className="ml-2 text-[11px] text-[#706E6B]">— {c.author}</span>
                </div>
                <div className="shrink-0 text-[11px] text-[#706E6B]">
                  <span className="mr-2 font-mono text-[#014486]">{c.sha}</span>
                  {c.date}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* VS Code Split IDE Workbench */}
      <div
        className={`grid grid-cols-1 overflow-hidden rounded-lg border shadow-sm lg:grid-cols-12 ${
          editorTheme === 'vs-dark'
            ? 'border-[#30363D] bg-[#1E1E1E] text-[#CCCCCC]'
            : 'border-[#DDDBDA] bg-white text-[#181818]'
        }`}
      >
        {/* Left Explorer Tree */}
        <div
          className={`flex flex-col border-b lg:col-span-4 lg:border-b-0 lg:border-r ${
            editorTheme === 'vs-dark' ? 'border-[#30363D] bg-[#252526]' : 'border-[#DDDBDA] bg-[#FAFAFA]'
          }`}
        >
          <div
            className={`space-y-2 border-b p-2.5 ${
              editorTheme === 'vs-dark' ? 'border-[#30363D]' : 'border-[#E5E5E5]'
            }`}
          >
            <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider opacity-80">
              <span>
                Explorer ({filteredTreeEntries.length}{' '}
                {viewMode === 'GIT_FILES' ? 'files' : 'metadata items'})
              </span>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => setExpandedDirs(new Set(collectAllDirPaths(fileTree)))}
                  className="rounded px-1.5 py-0.5 text-[10px] hover:bg-black/15"
                >
                  Expand All
                </button>
                <button
                  type="button"
                  onClick={() => setExpandedDirs(new Set())}
                  className="rounded px-1.5 py-0.5 text-[10px] hover:bg-black/15"
                >
                  Collapse
                </button>
              </div>
            </div>

            <div className="relative">
              <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 opacity-60" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Go to file (e.g. Odapoc_01__c, fields, Apex)..."
                className={`w-full rounded border py-1.5 pl-8 pr-2.5 text-xs focus:border-[#0176D3] focus:outline-none ${
                  editorTheme === 'vs-dark'
                    ? 'border-[#3C3C3C] bg-[#3C3C3C]/60 text-white placeholder-[#9CA3AF]'
                    : 'border-[#DDDBDA] bg-white text-[#181818]'
                }`}
              />
            </div>

            {viewMode === 'ORG_METADATA' && (
              <select
                value={orgTypeFilter}
                onChange={(e) => setOrgTypeFilter(e.target.value)}
                className={`w-full rounded border px-2 py-1 text-xs ${
                  editorTheme === 'vs-dark'
                    ? 'border-[#3C3C3C] bg-[#3C3C3C]/60 text-white'
                    : 'border-[#DDDBDA] bg-white text-[#181818]'
                }`}
              >
                {orgTypes.map((t) => (
                  <option key={t} value={t}>
                    {t === 'ALL' ? `All Metadata Types (${orgMetadata.length})` : t}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="h-[520px] overflow-y-auto py-1.5">
            {(viewMode === 'GIT_FILES' && loadingTree) || (viewMode === 'ORG_METADATA' && loadingOrgMeta) ? (
              <div className="p-6 text-center text-xs opacity-70">
                {viewMode === 'ORG_METADATA'
                  ? 'Querying Salesforce Org metadata...'
                  : 'Loading repository file tree...'}
              </div>
            ) : viewMode === 'GIT_FILES' && notFound ? (
              <div className="p-6 text-center text-xs opacity-75">
                Branch <code className="font-mono">{selectedBranch}</code> is not on origin yet.
              </div>
            ) : fileTree.length === 0 ? (
              <div className="p-6 text-center text-xs opacity-70">No matching files found.</div>
            ) : (
              renderTree(fileTree)
            )}
          </div>
        </div>

        {/* Right Code / Folder Viewer */}
        <div className="flex flex-col lg:col-span-8">
          {/* Azure Repos / VS Code Breadcrumbs */}
          <div
            className={`flex flex-wrap items-center justify-between gap-2 border-b px-3.5 py-2 text-xs ${
              editorTheme === 'vs-dark'
                ? 'border-[#30363D] bg-[#252526] text-[#CCCCCC]'
                : 'border-[#E5E5E5] bg-[#F3F3F3] text-[#444444]'
            }`}
          >
            <div className="flex flex-wrap items-center gap-1 font-mono text-[11px]">
              <button
                type="button"
                onClick={() => setSelectedFolder('force-app')}
                className="font-bold text-[#4FC1FF] hover:underline"
              >
                {viewMode === 'ORG_METADATA' ? activeOrg?.name || 'Org' : selectedBranch}
              </button>
              {breadcrumbParts.map((part, idx) => {
                const segPath = breadcrumbParts.slice(0, idx + 1).join('/');
                const isLast = idx === breadcrumbParts.length - 1;
                return (
                  <React.Fragment key={segPath}>
                    <span className="opacity-50">/</span>
                    <button
                      type="button"
                      onClick={() => {
                        if (!isLast || selectedFolder) {
                          setSelectedFolder(segPath);
                          setExpandedDirs((prev) => new Set(prev).add(segPath));
                        }
                      }}
                      className={`${
                        isLast
                          ? editorTheme === 'vs-dark'
                            ? 'font-semibold text-white'
                            : 'font-semibold text-[#181818]'
                          : 'hover:underline opacity-85'
                      }`}
                    >
                      {part}
                    </button>
                  </React.Fragment>
                );
              })}
            </div>

            <div className="flex items-center gap-2">
              {(loadingFile || loadingOrgFile) && (
                <span className="text-[11px] opacity-75">Retrieving...</span>
              )}
              {activeDisplayPath && (
                <button
                  type="button"
                  onClick={handleCopyPath}
                  className="inline-flex items-center gap-1 rounded border border-current/20 px-2 py-0.5 text-[11px] hover:bg-black/15"
                >
                  {copiedPath ? <Check className="h-3 w-3 text-[#2E844A]" /> : <Copy className="h-3 w-3" />}
                  {copiedPath ? 'Copied' : 'Copy Path'}
                </button>
              )}
            </div>
          </div>

          {/* Multi-file tabs for Live Org Component (e.g. .cls + .cls-meta.xml) */}
          {viewMode === 'ORG_METADATA' && !selectedFolder && orgRetrievedFiles.length > 1 && (
            <div
              className={`flex gap-1 overflow-x-auto border-b px-2 pt-1.5 text-[11px] ${
                editorTheme === 'vs-dark'
                  ? 'border-[#30363D] bg-[#1E1E1E]'
                  : 'border-[#E5E5E5] bg-[#FAFAFA]'
              }`}
            >
              {orgRetrievedFiles.map((f, i) => (
                <button
                  key={f.path}
                  type="button"
                  onClick={() => setActiveOrgSubFileIdx(i)}
                  className={`rounded-t border-t-2 px-3 py-1 font-mono ${
                    activeOrgSubFileIdx === i
                      ? editorTheme === 'vs-dark'
                        ? 'border-[#0176D3] bg-[#252526] text-white'
                        : 'border-[#0176D3] bg-white font-semibold text-[#014486]'
                      : 'border-transparent opacity-70 hover:opacity-100'
                  }`}
                >
                  {f.path.split('/').pop()}
                </button>
              ))}
            </div>
          )}

          {/* Folder listing OR Monaco Editor */}
          {selectedFolder ? (
            <div className="h-[530px] overflow-y-auto p-3">
              <div className="mb-2 text-xs font-semibold opacity-75">
                Folder: <code className="font-mono">{selectedFolder}</code> ({folderChildren.length} items)
              </div>
              <div
                className={`divide-y rounded border ${
                  editorTheme === 'vs-dark'
                    ? 'divide-[#30363D] border-[#30363D]'
                    : 'divide-[#E5E5E5] border-[#DDDBDA]'
                }`}
              >
                {folderChildren.map((child) => (
                  <button
                    key={`${child.path}:${child.meta?.fullName || ''}`}
                    type="button"
                    onClick={() => {
                      if (child.isDir) {
                        setSelectedFolder(child.path);
                        setExpandedDirs((prev) => new Set(prev).add(child.path));
                      } else {
                        setSelectedFolder(null);
                        if (viewMode === 'GIT_FILES') setSelectedFile(child.path);
                        else if (child.meta) setSelectedOrgItem(child.meta);
                      }
                    }}
                    className={`flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-xs ${
                      editorTheme === 'vs-dark' ? 'hover:bg-[#2A2D2E]' : 'hover:bg-[#F3F3F3]'
                    }`}
                  >
                    <div className="flex items-center gap-2 font-mono">
                      {child.isDir ? (
                        <Folder className="h-4 w-4 text-[#DC9656]" />
                      ) : (
                        <FileCode2 className="h-4 w-4 text-[#4FC1FF]" />
                      )}
                      <span>{child.name}</span>
                    </div>
                    {child.meta && (
                      <div className="flex items-center gap-3 text-[11px] opacity-65">
                        <span>{child.meta.type}</span>
                        {child.meta.lastModifiedByName && <span>{child.meta.lastModifiedByName}</span>}
                      </div>
                    )}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="h-[530px]">
              <Editor
                theme={editorTheme}
                language={getEditorLang(activeDisplayPath)}
                value={editorCode}
                options={{
                  readOnly: true,
                  minimap: { enabled: true },
                  fontSize: 12,
                  scrollBeyondLastLine: false,
                  wordWrap: 'on',
                }}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
