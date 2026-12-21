import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  BookmarkCheck,
  CheckCircle2,
  Cloud,
  FolderGit2,
  GitBranch,
  GitMerge,
  Grid,
  History,
  Layers,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  Terminal,
  Trash2,
} from 'lucide-react';
import { api } from './api';
import { GitBranchInfo, JobRecord, Org, Pipeline, Promotion, UserStory } from './types';
import { PipelineGraph } from './components/PipelineGraph';
import { CommitChangesPanel } from './components/CommitChangesPanel';
import { CreatePromotionModal } from './components/CreatePromotionModal';
import { PromotionDetailModal } from './components/PromotionDetailModal';
import { UserStoryRecordView } from './components/UserStoryRecordView';
import { BranchExplorerView } from './components/BranchExplorerView';
import { BranchLink } from './components/BranchLink';

type Tab = 'PIPELINE' | 'STORIES' | 'PROMOTIONS' | 'BRANCHES' | 'DEPLOYMENTS' | 'SETTINGS';

interface RouteState {
  tab: Tab;
  selectedStoryId: string | null;
  commitStoryId: string | null;
  newStoryEnvId: string | null;
  activePromoId: string | null;
  promoModalCfg: {
    sourceEnvId: string;
    targetEnvId: string;
    isBackPromotion: boolean;
  } | null;
  expandedJobId: string | null;
  selectedBranch: string | null;
  pipelineIdFromQuery: string | null;
}

function parseRoute(pathname: string, search: string): RouteState {
  const clean = pathname.replace(/\/+$/, '') || '/pipeline';
  const parts = clean.split('/').filter(Boolean);
  const qs = new URLSearchParams(search);
  const pipelineIdFromQuery = qs.get('pipeline');

  const base: RouteState = {
    tab: 'PIPELINE',
    selectedStoryId: null,
    commitStoryId: null,
    newStoryEnvId: null,
    activePromoId: null,
    promoModalCfg: null,
    expandedJobId: null,
    selectedBranch: null,
    pipelineIdFromQuery,
  };

  if (parts[0] === 'stories') {
    base.tab = 'STORIES';
    if (parts[1]) {
      base.selectedStoryId = decodeURIComponent(parts[1]);
      if (parts[2] === 'commit') {
        base.commitStoryId = base.selectedStoryId;
      }
    }
    return base;
  }

  if (parts[0] === 'promotions') {
    base.tab = 'PROMOTIONS';
    if (parts[1] === 'new') {
      const source = qs.get('source') || '';
      const target = qs.get('target') || '';
      if (source && target) {
        base.promoModalCfg = {
          sourceEnvId: source,
          targetEnvId: target,
          isBackPromotion: qs.get('back') === '1',
        };
      }
    } else if (parts[1]) {
      base.activePromoId = decodeURIComponent(parts[1]);
    }
    return base;
  }

  if (parts[0] === 'deployments') {
    base.tab = 'DEPLOYMENTS';
    if (parts[1]) {
      base.expandedJobId = decodeURIComponent(parts[1]);
    }
    return base;
  }

  if (parts[0] === 'branches') {
    base.tab = 'BRANCHES';
    const bParam = qs.get('branch');
    if (bParam) {
      base.selectedBranch = bParam;
    } else if (parts[1]) {
      base.selectedBranch = decodeURIComponent(parts.slice(1).join('/'));
    }
    return base;
  }

  if (parts[0] === 'settings') {
    base.tab = 'SETTINGS';
    return base;
  }

  if (parts[0] === 'pipeline' && parts[1] === 'new-story' && parts[2]) {
    base.newStoryEnvId = decodeURIComponent(parts[2]);
  }
  return base;
}

export function App() {
  const [route, setRoute] = useState<RouteState>(() =>
    parseRoute(window.location.pathname, window.location.search),
  );
  const [pipelines, setPipelines] = useState<Pipeline[]>([]);
  const [selectedPipelineId, setSelectedPipelineId] = useState<string>(
    () => route.pipelineIdFromQuery || '',
  );
  const [orgs, setOrgs] = useState<Org[]>([]);
  const [stories, setStories] = useState<UserStory[]>([]);
  const [promotions, setPromotions] = useState<Promotion[]>([]);
  const [branches, setBranches] = useState<GitBranchInfo[]>([]);
  const [jobs, setJobs] = useState<JobRecord[]>([]);

  const [globalSearch, setGlobalSearch] = useState('');
  const [jobLogsById, setJobLogsById] = useState<Record<string, string[]>>({});
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [wsConnected, setWsConnected] = useState(false);

  const [storyForm, setStoryForm] = useState({ storyKey: '', title: '', description: '', developer: 'Developer' });
  const [creatingStory, setCreatingStory] = useState(false);

  const navigate = useCallback(
    (path: string, replace = false) => {
      const targetUrl = new URL(path, window.location.origin);
      if (selectedPipelineId && !targetUrl.searchParams.has('pipeline')) {
        targetUrl.searchParams.set('pipeline', selectedPipelineId);
      }
      const finalPath = `${targetUrl.pathname}${targetUrl.search}`;
      if (replace) {
        window.history.replaceState(null, '', finalPath);
      } else {
        window.history.pushState(null, '', finalPath);
      }
      setRoute(parseRoute(targetUrl.pathname, targetUrl.search));
    },
    [selectedPipelineId],
  );

  useEffect(() => {
    if (window.location.pathname === '/') {
      navigate('/pipeline', true);
    }
    const onPop = () => {
      const parsed = parseRoute(window.location.pathname, window.location.search);
      setRoute(parsed);
      if (parsed.pipelineIdFromQuery) {
        setSelectedPipelineId(parsed.pipelineIdFromQuery);
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [navigate]);

  const tab = route.tab;
  const selectedStoryId = route.selectedStoryId;
  const expandedJobId = route.expandedJobId;
  const newStoryEnvId = route.newStoryEnvId;
  const promoModalCfg = route.promoModalCfg;
  const activePromoId = route.activePromoId;
  const commitStory = useMemo(
    () => (route.commitStoryId ? stories.find((s) => s.id === route.commitStoryId) || null : null),
    [route.commitStoryId, stories],
  );

  // Org form
  const [orgForm, setOrgForm] = useState({
    name: '',
    orgType: 'DEV' as 'SANDBOX' | 'DEV' | 'PROD',
    authMethod: 'OAUTH2' as 'OAUTH2' | 'SFDX_AUTH_URL' | 'CREDENTIALS',
    customLoginUrl: '',
    sfdxAuthUrl: '',
    username: '',
    password: '',
    securityToken: '',
  });
  const [orgMsg, setOrgMsg] = useState<string | null>(null);
  const [oauthConfig, setOAuthConfig] = useState<{
    configured: boolean;
    source: 'env' | 'db' | 'none';
    clientIdMasked: string;
    callbackUrl: string;
  } | null>(null);
  const [showOAuthSetup, setShowOAuthSetup] = useState(false);
  const [oauthAppForm, setOAuthAppForm] = useState({ clientId: '', clientSecret: '' });
  const [oauthStarting, setOauthStarting] = useState(false);

  // New Git Pipeline form
  const [pipeForm, setPipeForm] = useState({
    name: '',
    gitProvider: 'GITHUB',
    gitRepoUrl: '',
    gitToken: '',
    mainBranch: 'main',
    template: 'TWO_DEV' as 'TWO_DEV' | 'FOUR_ENV',
  });
  const [pipeMsg, setPipeMsg] = useState<string | null>(null);
  const [pipeError, setPipeError] = useState<string | null>(null);
  const [creatingPipeline, setCreatingPipeline] = useState(false);

  const selectedPipeline = pipelines.find((p) => p.id === selectedPipelineId) || pipelines[0];

  const loadAll = useCallback(async () => {
    const [pipes, orgList, jobList, oCfg] = await Promise.all([
      api.getPipelines(),
      api.getOrgs(),
      api.getJobs(),
      api.getOAuthConfig().catch(() => null),
    ]);
    setPipelines(pipes);
    setOrgs(orgList);
    setJobs(jobList);
    if (oCfg) setOAuthConfig(oCfg);

    const pid = selectedPipelineId && pipes.some((p) => p.id === selectedPipelineId)
      ? selectedPipelineId
      : pipes[0]?.id || '';
    if (pid !== selectedPipelineId) setSelectedPipelineId(pid);

    if (pid) {
      const [stList, prList, brList] = await Promise.all([
        api.getUserStories(pid),
        api.getPromotions(pid),
        api.getBranches(pid),
      ]);
      setStories(stList);
      setPromotions(prList);
      setBranches(brList);
    }
  }, [selectedPipelineId]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const loadAllRef = useRef(loadAll);
  loadAllRef.current = loadAll;

  useEffect(() => {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
    ws.onopen = () => setWsConnected(true);
    ws.onclose = () => setWsConnected(false);
    ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data) as {
          jobId: string;
          type: 'log' | 'status';
          message?: string;
          status?: string;
        };
        if (msg.type === 'log' && msg.message) {
          setJobLogsById((prev) => ({
            ...prev,
            [msg.jobId]: [...(prev[msg.jobId] || []), msg.message!],
          }));
        }
        if (msg.type === 'status') {
          loadAllRef.current();
        }
      } catch {
        // ignore
      }
    };
    return () => ws.close();
  }, []);

  const filteredStories = useMemo(() => {
    const q = globalSearch.trim().toLowerCase();
    if (!q) return stories;
    return stories.filter(
      (s) =>
        s.story_key.toLowerCase().includes(q) ||
        s.title.toLowerCase().includes(q) ||
        s.feature_branch.toLowerCase().includes(q),
    );
  }, [stories, globalSearch]);

  const filteredPromotions = useMemo(() => {
    const q = globalSearch.trim().toLowerCase();
    if (!q) return promotions;
    return promotions.filter(
      (p) =>
        p.promotion_key.toLowerCase().includes(q) ||
        p.name.toLowerCase().includes(q) ||
        p.promotion_branch.toLowerCase().includes(q),
    );
  }, [promotions, globalSearch]);

  const runningJobsCount = jobs.filter((j) => j.status === 'RUNNING' || j.status === 'QUEUED').length;

  const handleCreateStory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPipeline || !newStoryEnvId || creatingStory) return;
    setCreatingStory(true);
    try {
      const created = await api.createUserStory({
        pipelineId: selectedPipeline.id,
        environmentId: newStoryEnvId,
        ...storyForm,
      });
      // Navigate immediately so modal closes right away without waiting for background git/pipeline refresh
      navigate(`/stories/${encodeURIComponent(created.id)}`);
      setStoryForm({ storyKey: '', title: '', description: '', developer: 'Developer' });
      void loadAll();
    } finally {
      setCreatingStory(false);
    }
  };

  useEffect(() => {
    const onMsg = (evt: MessageEvent) => {
      if (evt.data && evt.data.type === 'odapoc-sf-oauth-complete') {
        setOauthStarting(false);
        setOrgMsg(evt.data.message || (evt.data.ok ? 'Connected org!' : 'OAuth failed.'));
        if (evt.data.ok) {
          setOrgForm((prev) => ({ ...prev, name: '', customLoginUrl: '' }));
          loadAllRef.current();
        }
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, []);

  const handleAddOrg = async (e: React.FormEvent) => {
    e.preventDefault();
    setOrgMsg(null);
    if (orgForm.authMethod === 'OAUTH2') {
      setOauthStarting(true);
      try {
        const res = await api.startSalesforceOAuth({
          name: orgForm.name,
          orgType: orgForm.orgType,
          customLoginUrl: orgForm.customLoginUrl || undefined,
        });
        const popup = window.open(
          res.authorizeUrl,
          'odapoc_sf_oauth',
          'width=620,height=760,menubar=no,toolbar=no',
        );
        if (!popup) {
          window.location.href = res.authorizeUrl;
        }
      } catch (err) {
        setOauthStarting(false);
        setOrgMsg(err instanceof Error ? err.message : String(err));
      }
      return;
    }

    try {
      const res = await api.createOrg(orgForm);
      setOrgMsg(
        res.verification.ok
          ? `Connected ${res.org.name} successfully!`
          : `Saved org, but verification failed: ${res.verification.error}`,
      );
      setOrgForm({
        name: '',
        orgType: 'DEV',
        authMethod: 'OAUTH2',
        customLoginUrl: '',
        sfdxAuthUrl: '',
        username: '',
        password: '',
        securityToken: '',
      });
      loadAll();
    } catch (err) {
      setOrgMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveOAuthApp = async (e: React.SyntheticEvent) => {
    e.preventDefault();
    setOrgMsg(null);
    try {
      const cfg = await api.saveOAuthConfig(oauthAppForm.clientId, oauthAppForm.clientSecret);
      setOAuthConfig(cfg);
      setOAuthAppForm({ clientId: '', clientSecret: '' });
      setShowOAuthSetup(false);
      setOrgMsg('Saved Salesforce Connected App credentials! Now click "Login with Salesforce (OAuth 2.0)".');
    } catch (err) {
      setOrgMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCreatePipeline = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creatingPipeline) return;
    setPipeMsg(null);
    setPipeError(null);
    setCreatingPipeline(true);
    try {
      const mainBr = pipeForm.mainBranch || 'main';
      const isTwoDev = pipeForm.template === 'TWO_DEV';
      const realOrgs = orgs.filter((o) => o.auth_method !== 'DEMO');
      const environments = isTwoDev
        ? [
            {
              name: 'Dev Org 1',
              envType: 'DEV',
              gitBranch: 'env/dev1',
              orgId: realOrgs[0]?.id || undefined,
              posX: 80,
              posY: 130,
            },
            {
              name: 'Dev Org 2 (Target)',
              envType: 'PROD',
              gitBranch: mainBr,
              orgId: realOrgs[1]?.id || undefined,
              posX: 480,
              posY: 130,
            },
          ]
        : [
            { name: 'Dev 1', envType: 'DEV', gitBranch: 'env/dev1', posX: 40, posY: 120 },
            { name: 'INT', envType: 'INT', gitBranch: 'env/int', posX: 340, posY: 120 },
            { name: 'UAT', envType: 'UAT', gitBranch: 'env/uat', posX: 640, posY: 120 },
            { name: 'Production', envType: 'PROD', gitBranch: mainBr, posX: 940, posY: 120 },
          ];
      const connections = isTwoDev
        ? [{ sourceEnvName: 'Dev Org 1', targetEnvName: 'Dev Org 2 (Target)', testLevel: 'NoTestRun' }]
        : [
            { sourceEnvName: 'Dev 1', targetEnvName: 'INT', testLevel: 'NoTestRun' },
            { sourceEnvName: 'INT', targetEnvName: 'UAT', testLevel: 'RunLocalTests' },
            { sourceEnvName: 'UAT', targetEnvName: 'Production', testLevel: 'RunLocalTests' },
          ];

      const res = await api.createPipeline({
        name: pipeForm.name,
        gitProvider: pipeForm.gitProvider,
        gitRepoUrl: pipeForm.gitRepoUrl,
        gitToken: pipeForm.gitToken,
        mainBranch: mainBr,
        environments,
        connections,
      });
      setSelectedPipelineId(res.id);
      setPipeMsg('Pipeline created & Git branches initialized!');
      setPipeForm({
        name: '',
        gitProvider: 'GITHUB',
        gitRepoUrl: '',
        gitToken: '',
        mainBranch: 'main',
        template: 'TWO_DEV',
      });
      await loadAll();
      navigate(`/pipeline?pipeline=${encodeURIComponent(res.id)}`);
    } catch (err) {
      setPipeError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreatingPipeline(false);
    }
  };

  const handleResetDemo = async () => {
    const res = await api.resetDemo();
    setSelectedPipelineId(res.pipelineId);
    setActiveJobId(null);
    setJobLogsById({});
    await loadAll();
    navigate(`/pipeline?pipeline=${encodeURIComponent(res.pipelineId)}`);
  };

  const envMap = new Map((selectedPipeline?.environments || []).map((e) => [e.id, e]));

  return (
    <div className="min-h-screen bg-[#F3F3F3] text-[#181818]">
      {/* Salesforce Lightning Global Utility Header */}
      <header className="sticky top-0 z-30 border-b border-[#DDDBDA] bg-white shadow-2xs">
        <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-4 px-4 py-2.5">
          {/* Left: Cloud / App Launcher + Odapoc Brand */}
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-md bg-[#0176D3] text-white">
              <Cloud className="h-5 w-5" />
            </div>
            <button
              onClick={() => navigate('/pipeline')}
              className="flex items-center gap-2 text-left"
            >
              <Grid className="h-4 w-4 text-[#706E6B]" />
              <div>
                <div className="text-sm font-bold leading-tight text-[#181818]">
                  Odapoc Release Manager
                </div>
                <div className="text-[10px] font-semibold uppercase tracking-wider text-[#0176D3]">
                  Salesforce Lightning • Git Engine
                </div>
              </div>
            </button>
          </div>

          {/* Center: Salesforce Global Search */}
          <div className="hidden max-w-md flex-1 md:block">
            <div className="relative">
              <Search className="absolute left-3 top-2 h-4 w-4 text-[#706E6B]" />
              <input
                value={globalSearch}
                onChange={(e) => setGlobalSearch(e.target.value)}
                placeholder="Search User Stories, Promotions, or Git branches..."
                className="w-full rounded-md border border-[#DDDBDA] bg-[#F3F3F3] py-1.5 pl-9 pr-3 text-xs text-[#181818] placeholder-[#706E6B] focus:border-[#0176D3] focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          {/* Right: Pipeline Selector & Utility Actions */}
          <div className="flex items-center gap-2.5">
            {pipelines.length > 0 && (
              <select
                value={selectedPipeline?.id || ''}
                onChange={(e) => {
                  const nextPid = e.target.value;
                  setSelectedPipelineId(nextPid);
                  navigate(`/pipeline?pipeline=${encodeURIComponent(nextPid)}`);
                }}
                className="rounded border border-[#DDDBDA] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#181818] focus:border-[#0176D3] focus:outline-none"
              >
                {pipelines.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.git_provider})
                  </option>
                ))}
              </select>
            )}

            <button
              onClick={() => navigate('/settings')}
              title="Create a new Git / Dev-to-Dev Pipeline"
              className="inline-flex items-center gap-1 rounded border border-[#0176D3] bg-[#EEF4FF] px-2.5 py-1.5 text-xs font-semibold text-[#014486] hover:bg-[#DDEAFF]"
            >
              <Plus className="h-3.5 w-3.5" /> New Pipeline
            </button>

            {selectedPipeline && (
              <button
                onClick={async () => {
                  const { jobId } = await api.syncPipeline(selectedPipeline.id);
                  setActiveJobId(jobId);
                }}
                className="inline-flex items-center gap-1 rounded border border-[#DDDBDA] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#444444] hover:bg-[#F3F3F3]"
                title="Fetch latest Git refs from remote"
              >
                <RefreshCw className="h-3.5 w-3.5 text-[#0176D3]" /> Sync Git
              </button>
            )}

            <button
              onClick={handleResetDemo}
              title="Reset sample demo pipeline"
              className="inline-flex items-center gap-1 rounded border border-[#DDDBDA] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#444444] hover:bg-[#F3F3F3]"
            >
              <RotateCcw className="h-3.5 w-3.5 text-[#706E6B]" /> Reset Demo
            </button>

            <button
              onClick={() => navigate('/deployments')}
              className="relative flex items-center gap-1 rounded border border-[#DDDBDA] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#444444] hover:bg-[#F3F3F3]"
              title="Live Worker Status"
            >
              <Bell className="h-3.5 w-3.5 text-[#0176D3]" />
              <span
                className={`h-2 w-2 rounded-full ${wsConnected ? 'bg-[#2E844A]' : 'bg-[#BA0517]'}`}
              />
              {runningJobsCount > 0 && (
                <span className="rounded-full bg-[#0176D3] px-1.5 text-[10px] text-white">
                  {runningJobsCount}
                </span>
              )}
            </button>
          </div>
        </div>

        {/* Lightning App Navigation Bar */}
        <nav className="border-t border-[#E5E5E5] bg-white">
          <div className="mx-auto flex max-w-[1440px] gap-1 overflow-x-auto px-4">
            {[
              { id: 'PIPELINE', path: '/pipeline', label: 'Pipeline Manager', icon: Layers },
              { id: 'STORIES', path: '/stories', label: `User Stories (${stories.length})`, icon: BookmarkCheck },
              { id: 'PROMOTIONS', path: '/promotions', label: `Promotions (${promotions.length})`, icon: GitMerge },
              { id: 'BRANCHES', path: '/branches', label: 'Branches & Files', icon: FolderGit2 },
              { id: 'DEPLOYMENTS', path: '/deployments', label: `Deployment History (${jobs.length})`, icon: History },
              { id: 'SETTINGS', path: '/settings', label: `Environments & Orgs (${orgs.length})`, icon: Settings },
            ].map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => navigate(item.path)}
                  className={`flex items-center gap-1.5 whitespace-nowrap border-b-[3px] px-4 py-2.5 text-xs font-semibold transition ${
                    active
                      ? 'border-[#0176D3] bg-[#EEF4FF]/50 text-[#0176D3]'
                      : 'border-transparent text-[#444444] hover:bg-[#F3F3F3] hover:text-[#181818]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {item.label}
                </button>
              );
            })}
          </div>
        </nav>
      </header>

      <main className="mx-auto max-w-[1440px] space-y-5 p-4 md:p-6">
        {/* PIPELINE MANAGER TAB */}
        {tab === 'PIPELINE' && selectedPipeline && (
          <div className="space-y-5">
            {/* SLDS Object Header Card */}
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-[#DDDBDA] bg-white p-4 shadow-xs">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-md bg-[#0176D3] text-white">
                  <Layers className="h-5 w-5" />
                </div>
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[#706E6B]">
                    Odapoc Deployment Pipeline
                  </div>
                  <h2 className="text-lg font-bold text-[#181818]">{selectedPipeline.name}</h2>
                  <p className="font-mono text-[11px] text-[#706E6B]">
                    Git Remote: {selectedPipeline.git_repo_url} • Production Branch: {selectedPipeline.main_branch}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  onClick={() => navigate(`/pipeline/new-story/${selectedPipeline.environments[0]?.id || ''}`)}
                  className="inline-flex items-center gap-1.5 rounded border border-[#DDDBDA] bg-white px-3.5 py-2 text-xs font-semibold text-[#0176D3] hover:bg-[#EEF4FF]"
                >
                  <Plus className="h-4 w-4" /> New User Story
                </button>
                {selectedPipeline.environments.length >= 2 && (
                  <button
                    onClick={() => {
                      const src = selectedPipeline.environments[0].id;
                      const dst = selectedPipeline.environments[2]?.id || selectedPipeline.environments[1].id;
                      navigate(`/promotions/new?source=${encodeURIComponent(src)}&target=${encodeURIComponent(dst)}&back=0`);
                    }}
                    className="inline-flex items-center gap-1.5 rounded bg-[#0176D3] px-4 py-2 text-xs font-semibold text-white hover:bg-[#014486]"
                  >
                    <GitMerge className="h-4 w-4" /> New Promotion
                  </button>
                )}
              </div>
            </div>

            <PipelineGraph
              pipeline={selectedPipeline}
              orgs={orgs}
              gitRepoUrl={selectedPipeline.git_repo_url}
              gitProvider={selectedPipeline.git_provider}
              onNewStoryClick={(envId) => navigate(`/pipeline/new-story/${encodeURIComponent(envId)}`)}
              onChangeEnvOrg={async (envId, orgId) => {
                await api.updateEnvironmentOrg(envId, orgId);
                loadAll();
              }}
              onPromoteClick={(srcId, dstId, back) =>
                navigate(`/promotions/new?source=${encodeURIComponent(srcId)}&target=${encodeURIComponent(dstId)}&back=${back ? '1' : '0'}`)
              }
              onOpenBranch={(branch) => navigate(`/branches?branch=${encodeURIComponent(branch)}`)}
            />

            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              {/* Git Branches Card */}
              <div className="rounded-lg border border-[#DDDBDA] bg-white p-4 shadow-xs">
                <h3 className="mb-3 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#444444]">
                  <GitBranch className="h-4 w-4 text-[#0176D3]" /> Git Repository Branches (Origin)
                </h3>
                <div className="max-h-64 divide-y divide-[#E5E5E5] overflow-y-auto text-xs">
                  {branches.map((b) => (
                    <div key={b.branch} className="flex items-center justify-between gap-3 py-2.5">
                      <div className="min-w-0">
                        <BranchLink
                          branch={b.branch}
                          gitRepoUrl={selectedPipeline.git_repo_url}
                          gitProvider={selectedPipeline.git_provider}
                          onOpenBranch={(branch) => navigate(`/branches?branch=${encodeURIComponent(branch)}`)}
                          showIcon={false}
                        />
                        <div className="truncate text-[#706E6B]">{b.subject}</div>
                      </div>
                      <div className="shrink-0 text-right">
                        <span className="rounded bg-[#F3F3F3] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[#444444]">
                          {b.sha}
                        </span>
                        <div className="mt-0.5 text-[10px] text-[#706E6B]">{b.date}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Recent Deployment & Git Jobs */}
              <div className="rounded-lg border border-[#DDDBDA] bg-white p-4 shadow-xs">
                <h3 className="mb-3 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#444444]">
                  <Terminal className="h-4 w-4 text-[#2E844A]" /> Recent Odapoc Jobs
                </h3>
                <div className="max-h-64 space-y-2 overflow-y-auto text-xs">
                  {jobs.slice(0, 8).map((j) => {
                    const logs = jobLogsById[j.id] || (j.logs_json ? (JSON.parse(j.logs_json) as string[]) : []);
                    return (
                      <div
                        key={j.id}
                        onClick={() => navigate(`/deployments/${encodeURIComponent(j.id)}`)}
                        className="cursor-pointer rounded border border-[#DDDBDA] bg-[#FAFAFA] p-2.5 hover:border-[#0176D3]"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-mono font-bold text-[#181818]">{j.job_type}</span>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                              j.status === 'SUCCEEDED'
                                ? 'bg-[#DEF9F3] text-[#2E844A]'
                                : j.status === 'WAITING_CONFLICT'
                                  ? 'bg-[#FEF0DF] text-[#A96404]'
                                  : j.status === 'FAILED'
                                    ? 'bg-[#FEDED8] text-[#BA0517]'
                                    : 'bg-[#EEF4FF] text-[#0176D3]'
                            }`}
                          >
                            {j.status}
                          </span>
                        </div>
                        {logs.length > 0 && (
                          <div className="mt-1 truncate font-mono text-[11px] text-[#706E6B]">
                            {logs[logs.length - 1]}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* USER STORIES TAB (List View, Record Page, or Selective Commit Panel) */}
        {tab === 'STORIES' && selectedPipeline && (
          commitStory ? (
            <CommitChangesPanel
              story={commitStory}
              env={envMap.get(commitStory.environment_id)}
              gitRepoUrl={selectedPipeline.git_repo_url}
              gitProvider={selectedPipeline.git_provider}
              onBack={() => navigate(`/stories/${encodeURIComponent(commitStory.id)}`)}
              onCommitted={(jobId) => {
                setActiveJobId(jobId);
                navigate(`/stories/${encodeURIComponent(commitStory.id)}`);
                loadAll();
              }}
              onOpenBranch={(branch) => navigate(`/branches?branch=${encodeURIComponent(branch)}`)}
            />
          ) : selectedStoryId ? (
            <UserStoryRecordView
              storyId={selectedStoryId}
              env={stories.find((s) => s.id === selectedStoryId) ? envMap.get(stories.find((s) => s.id === selectedStoryId)!.environment_id) : undefined}
              gitRepoUrl={selectedPipeline.git_repo_url}
              gitProvider={selectedPipeline.git_provider}
              onBack={() => navigate('/stories')}
              onOpenCommit={(st) => navigate(`/stories/${encodeURIComponent(st.id)}/commit`)}
              onOpenBranch={(branch) => navigate(`/branches?branch=${encodeURIComponent(branch)}`)}
            />
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#DDDBDA] bg-white p-4 shadow-xs">
                <div className="flex items-center gap-3">
                  <div className="flex h-9 w-9 items-center justify-center rounded-md bg-[#0176D3] text-white">
                    <BookmarkCheck className="h-5 w-5" />
                  </div>
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[#706E6B]">
                      Odapoc Object
                    </div>
                    <h2 className="text-base font-bold text-[#181818]">User Stories</h2>
                  </div>
                </div>
                <button
                  onClick={() => navigate(`/pipeline/new-story/${encodeURIComponent(selectedPipeline.environments[0]?.id || '')}`)}
                  className="inline-flex items-center gap-1.5 rounded bg-[#0176D3] px-4 py-2 text-xs font-semibold text-white hover:bg-[#014486]"
                >
                  <Plus className="h-4 w-4" /> New User Story
                </button>
              </div>

              <div className="overflow-hidden rounded-lg border border-[#DDDBDA] bg-white shadow-xs">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#DDDBDA] bg-[#F3F3F3] text-[#444444]">
                    <tr>
                      <th className="p-3.5 font-semibold">User Story #</th>
                      <th className="p-3.5 font-semibold">Title</th>
                      <th className="p-3.5 font-semibold">Environment</th>
                      <th className="p-3.5 font-semibold">Feature Branch</th>
                      <th className="p-3.5 font-semibold">Status</th>
                      <th className="p-3.5 text-right font-semibold">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E5E5E5]">
                    {filteredStories.map((st) => (
                      <tr key={st.id} className="hover:bg-[#F3F3F3]/60">
                        <td className="p-3.5">
                          <button
                            onClick={() => navigate(`/stories/${encodeURIComponent(st.id)}`)}
                            className="font-mono font-bold text-[#0176D3] hover:underline"
                          >
                            {st.story_key}
                          </button>
                        </td>
                        <td className="p-3.5">
                          <button
                            onClick={() => navigate(`/stories/${encodeURIComponent(st.id)}`)}
                            className="text-left font-semibold text-[#181818] hover:text-[#0176D3]"
                          >
                            {st.title}
                          </button>
                          {st.description && <div className="text-[11px] text-[#706E6B]">{st.description}</div>}
                        </td>
                        <td className="p-3.5 font-medium text-[#444444]">{st.environment_name}</td>
                        <td className="p-3.5">
                          <BranchLink
                            branch={st.feature_branch}
                            gitRepoUrl={selectedPipeline.git_repo_url}
                            gitProvider={selectedPipeline.git_provider}
                            onOpenBranch={(branch) => navigate(`/branches?branch=${encodeURIComponent(branch)}`)}
                          />
                        </td>
                        <td className="p-3.5">
                          <span
                            className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                              st.status === 'PROMOTED'
                                ? 'bg-[#DEF9F3] text-[#2E844A]'
                                : st.status === 'READY'
                                  ? 'bg-[#EEF4FF] text-[#0176D3]'
                                  : 'bg-[#F3F3F3] text-[#706E6B]'
                            }`}
                          >
                            {st.status}
                          </span>
                        </td>
                        <td className="p-3.5 text-right">
                          <div className="inline-flex gap-2">
                            <button
                              onClick={() => navigate(`/stories/${encodeURIComponent(st.id)}`)}
                              className="rounded border border-[#DDDBDA] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#444444] hover:bg-[#F3F3F3]"
                            >
                              Open
                            </button>
                            <button
                              onClick={() => navigate(`/stories/${encodeURIComponent(st.id)}/commit`)}
                              className="rounded bg-[#0176D3] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#014486]"
                            >
                              Commit Changes
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )
        )}

        {/* PROMOTIONS TAB */}
        {tab === 'PROMOTIONS' && selectedPipeline && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#DDDBDA] bg-white p-4 shadow-xs">
              <div className="flex items-center gap-3">
                <div className="flex h-9 w-9 items-center justify-center rounded-md bg-[#7F8DE1] text-white">
                  <GitMerge className="h-5 w-5" />
                </div>
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[#706E6B]">
                    Copado Object
                  </div>
                  <h2 className="text-base font-bold text-[#181818]">Promotions & Back-Promotions</h2>
                </div>
              </div>
              {selectedPipeline.environments.length >= 2 && (
                <button
                  onClick={() => {
                    const src = selectedPipeline.environments[0].id;
                    const dst = selectedPipeline.environments[2]?.id || selectedPipeline.environments[1].id;
                    navigate(`/promotions/new?source=${encodeURIComponent(src)}&target=${encodeURIComponent(dst)}&back=0`);
                  }}
                  className="inline-flex items-center gap-1.5 rounded bg-[#0176D3] px-4 py-2 text-xs font-semibold text-white hover:bg-[#014486]"
                >
                  <Plus className="h-4 w-4" /> New Promotion
                </button>
              )}
            </div>

            <div className="overflow-hidden rounded-lg border border-[#DDDBDA] bg-white shadow-xs">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#DDDBDA] bg-[#F3F3F3] text-[#444444]">
                  <tr>
                    <th className="p-3.5 font-semibold">Promotion #</th>
                    <th className="p-3.5 font-semibold">Name</th>
                    <th className="p-3.5 font-semibold">Source → Destination</th>
                    <th className="p-3.5 font-semibold">Promotion Branch</th>
                    <th className="p-3.5 font-semibold">Status</th>
                    <th className="p-3.5 text-right font-semibold">Record</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5E5E5]">
                  {filteredPromotions.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="p-6 text-center text-[#706E6B]">
                        No promotions yet. Click <strong>Promote</strong> on a pipeline arrow or <strong>New Promotion</strong> above.
                      </td>
                    </tr>
                  ) : (
                    filteredPromotions.map((pr) => (
                      <tr
                        key={pr.id}
                        onClick={() => navigate(`/promotions/${encodeURIComponent(pr.id)}`)}
                        className="cursor-pointer hover:bg-[#F3F3F3]/60"
                      >
                        <td className="p-3.5 font-mono font-bold text-[#0176D3]">{pr.promotion_key}</td>
                        <td className="p-3.5 font-semibold text-[#181818]">
                          {pr.name}
                          {pr.is_back_promotion ? (
                            <span className="ml-2 rounded bg-[#FEF0DF] px-1.5 py-0.5 text-[10px] font-bold text-[#A96404]">
                              BACK-PROMO
                            </span>
                          ) : null}
                        </td>
                        <td className="p-3.5 text-[#444444]">
                          {pr.source_env_name} → <strong>{pr.target_env_name}</strong>
                        </td>
                        <td
                          className="p-3.5"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <BranchLink
                            branch={pr.promotion_branch}
                            gitRepoUrl={selectedPipeline.git_repo_url}
                            gitProvider={selectedPipeline.git_provider}
                            onOpenBranch={(branch) => navigate(`/branches?branch=${encodeURIComponent(branch)}`)}
                          />
                        </td>
                        <td className="p-3.5">
                          <span
                            className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                              pr.status === 'COMPLETED'
                                ? 'bg-[#DEF9F3] text-[#2E844A]'
                                : pr.status === 'CONFLICT'
                                  ? 'bg-[#FEF0DF] text-[#A96404]'
                                  : pr.status === 'FAILED'
                                    ? 'bg-[#FEDED8] text-[#BA0517]'
                                    : 'bg-[#EEF4FF] text-[#0176D3]'
                            }`}
                          >
                            {pr.status}
                          </span>
                        </td>
                        <td className="p-3.5 text-right font-semibold text-[#0176D3]">Open →</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* BRANCHES & ORG FILES EXPLORER TAB */}
        {tab === 'BRANCHES' && selectedPipeline && (
          <BranchExplorerView
            pipeline={selectedPipeline}
            branches={branches}
            orgs={orgs}
            initialBranch={route.selectedBranch}
            onSelectBranch={(branch) => navigate(`/branches?branch=${encodeURIComponent(branch)}`)}
          />
        )}

        {/* DEPLOYMENT HISTORY TAB */}
        {tab === 'DEPLOYMENTS' && (
          <div className="space-y-4">
            <div className="flex items-center gap-3 rounded-lg border border-[#DDDBDA] bg-white p-4 shadow-xs">
              <div className="flex h-9 w-9 items-center justify-center rounded-md bg-[#2E844A] text-white">
                <History className="h-5 w-5" />
              </div>
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[#706E6B]">
                  Odapoc Execution Engine
                </div>
                <h2 className="text-base font-bold text-[#181818]">Deployment & Git Job History</h2>
              </div>
            </div>

            <div className="space-y-2.5">
              {jobs.map((j) => {
                const logs = jobLogsById[j.id] || (j.logs_json ? (JSON.parse(j.logs_json) as string[]) : []);
                const isExpanded = expandedJobId === j.id;
                return (
                  <div key={j.id} className="overflow-hidden rounded-lg border border-[#DDDBDA] bg-white shadow-xs">
                    <div
                      onClick={() => navigate(isExpanded ? '/deployments' : `/deployments/${encodeURIComponent(j.id)}`)}
                      className="flex cursor-pointer items-center justify-between px-4 py-3 hover:bg-[#FAFAFA]"
                    >
                      <div className="flex items-center gap-3 text-xs">
                        <span className="font-mono font-bold text-[#0176D3]">{j.job_type}</span>
                        <span className="font-mono text-[#706E6B]">{j.id}</span>
                        <span className="text-[#706E6B]">{new Date(j.created_at).toLocaleString()}</span>
                      </div>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                          j.status === 'SUCCEEDED'
                            ? 'bg-[#DEF9F3] text-[#2E844A]'
                            : j.status === 'WAITING_CONFLICT'
                              ? 'bg-[#FEF0DF] text-[#A96404]'
                              : j.status === 'FAILED'
                                ? 'bg-[#FEDED8] text-[#BA0517]'
                                : 'bg-[#EEF4FF] text-[#0176D3]'
                        }`}
                      >
                        {j.status}
                      </span>
                    </div>
                    {isExpanded && (
                      <div className="border-t border-[#E5E5E5] bg-[#16325C] p-3 font-mono text-xs text-[#E5F7EF]">
                        {logs.map((line, i) => (
                          <div key={i} className="leading-relaxed">
                            {line}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* ENVIRONMENTS & ORGS TAB */}
        {tab === 'SETTINGS' && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* Connect Salesforce Org */}
            <div className="space-y-4 rounded-lg border border-[#DDDBDA] bg-white p-5 shadow-xs">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded bg-[#0176D3] text-white">
                  <Cloud className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-[#181818]">Salesforce Org Credentials</h2>
                  <p className="text-xs text-[#706E6B]">
                    Encrypted at rest (AES-256-GCM). Link credentials directly on each Environment card in Pipeline Manager.
                  </p>
                </div>
              </div>

              <form onSubmit={handleAddOrg} className="space-y-3 rounded border border-[#E5E5E5] bg-[#FAFAFA] p-4">
                <div className="grid grid-cols-2 gap-3">
                  <input
                    required
                    placeholder="Credential Name (e.g. QA Sandbox)"
                    value={orgForm.name}
                    onChange={(e) => setOrgForm({ ...orgForm, name: e.target.value })}
                    className="rounded border border-[#DDDBDA] bg-white px-3 py-2 text-xs text-[#181818]"
                  />
                  <select
                    value={orgForm.orgType}
                    onChange={(e) => setOrgForm({ ...orgForm, orgType: e.target.value as 'SANDBOX' | 'DEV' | 'PROD' })}
                    className="rounded border border-[#DDDBDA] bg-white px-3 py-2 text-xs text-[#181818]"
                  >
                    <option value="SANDBOX">Sandbox (test.salesforce.com)</option>
                    <option value="DEV">Developer Edition (login.salesforce.com)</option>
                    <option value="PROD">Production (login.salesforce.com)</option>
                  </select>
                </div>

                <select
                  value={orgForm.authMethod}
                  onChange={(e) =>
                    setOrgForm({
                      ...orgForm,
                      authMethod: e.target.value as 'OAUTH2' | 'SFDX_AUTH_URL' | 'CREDENTIALS',
                    })
                  }
                  className="w-full rounded border border-[#DDDBDA] bg-white px-3 py-2 text-xs text-[#181818]"
                >
                  <option value="OAUTH2">Login with Salesforce (OAuth 2.0 — Online Recommended)</option>
                  <option value="SFDX_AUTH_URL">SFDX Auth URL (force://...)</option>
                  <option value="CREDENTIALS">Username + Password + Security Token</option>
                </select>

                {orgForm.authMethod === 'OAUTH2' ? (
                  <div className="space-y-2.5 rounded border border-[#DDDBDA] bg-white p-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-semibold text-[#181818]">OAuth Connected App: </span>
                        {oauthConfig?.configured ? (
                          <span className="rounded bg-[#DEF9F3] px-2 py-0.5 text-[11px] font-bold text-[#2E844A]">
                            Ready ({oauthConfig.clientIdMasked} • {oauthConfig.source === 'env' ? 'Env' : 'Saved'})
                          </span>
                        ) : (
                          <span className="rounded bg-[#FEF0DF] px-2 py-0.5 text-[11px] font-bold text-[#A96404]">
                            Setup Required Once
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowOAuthSetup((v) => !v)}
                        className="font-semibold text-[#0176D3] hover:underline"
                      >
                        {showOAuthSetup ? 'Hide App Setup' : oauthConfig?.configured ? 'Update App Keys' : 'Configure Connected App'}
                      </button>
                    </div>

                    <input
                      placeholder="Optional My Domain Login URL (e.g. https://mycompany.my.salesforce.com)"
                      value={orgForm.customLoginUrl}
                      onChange={(e) => setOrgForm({ ...orgForm, customLoginUrl: e.target.value })}
                      className="w-full rounded border border-[#DDDBDA] bg-white px-3 py-1.5 font-mono text-[11px] text-[#181818]"
                    />

                    {(showOAuthSetup || !oauthConfig?.configured) && (
                      <div className="space-y-2 rounded border border-[#E5E5E5] bg-[#FAFAFA] p-2.5 text-[11px] text-[#444444]">
                        <div className="font-semibold text-[#181818]">
                          1-Time Setup in any Salesforce Org (Setup → App Manager → New External Client App / Connected App):
                        </div>
                        <div className="space-y-1">
                          <div>
                            1. Enable OAuth Settings and set <strong>Callback URL</strong> to:
                          </div>
                          <div className="flex items-center justify-between gap-2 rounded border border-[#DDDBDA] bg-white px-2 py-1 font-mono text-[10px] text-[#014486]">
                            <span className="truncate">
                              {oauthConfig?.callbackUrl || `${window.location.origin}/api/oauth/salesforce/callback`}
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                const url =
                                  oauthConfig?.callbackUrl ||
                                  `${window.location.origin}/api/oauth/salesforce/callback`;
                                navigator.clipboard.writeText(url);
                                setOrgMsg('Copied OAuth Callback URL!');
                              }}
                              className="shrink-0 font-sans font-semibold text-[#0176D3] hover:underline"
                            >
                              Copy
                            </button>
                          </div>
                          <div>
                            2. Select OAuth Scopes: <code className="font-mono">Manage user data via APIs (api)</code> &amp;{' '}
                            <code className="font-mono">Perform requests at any time (refresh_token, offline_access)</code>.
                          </div>
                          <div>3. Paste the Consumer Key &amp; Consumer Secret below:</div>
                        </div>
                        <div className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-2">
                          <input
                            placeholder="Consumer Key (Client ID)"
                            value={oauthAppForm.clientId}
                            onChange={(e) => setOAuthAppForm({ ...oauthAppForm, clientId: e.target.value })}
                            className="rounded border border-[#DDDBDA] bg-white px-2.5 py-1.5 font-mono text-[11px] text-[#181818]"
                          />
                          <input
                            type="password"
                            placeholder="Consumer Secret"
                            value={oauthAppForm.clientSecret}
                            onChange={(e) => setOAuthAppForm({ ...oauthAppForm, clientSecret: e.target.value })}
                            className="rounded border border-[#DDDBDA] bg-white px-2.5 py-1.5 font-mono text-[11px] text-[#181818]"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={handleSaveOAuthApp}
                          disabled={!oauthAppForm.clientId.trim()}
                          className="rounded border border-[#0176D3] bg-white px-3 py-1 text-[11px] font-semibold text-[#0176D3] hover:bg-[#EEF4FF] disabled:opacity-50"
                        >
                          Save Connected App Keys
                        </button>
                      </div>
                    )}
                  </div>
                ) : orgForm.authMethod === 'SFDX_AUTH_URL' ? (
                  <input
                    required
                    type="password"
                    placeholder="force://PlatformCLI::refreshToken@your-domain.my.salesforce.com"
                    value={orgForm.sfdxAuthUrl}
                    onChange={(e) => setOrgForm({ ...orgForm, sfdxAuthUrl: e.target.value })}
                    className="w-full rounded border border-[#DDDBDA] bg-white px-3 py-2 font-mono text-xs text-[#181818]"
                  />
                ) : (
                  <div className="grid grid-cols-3 gap-2">
                    <input
                      required
                      placeholder="Username"
                      value={orgForm.username}
                      onChange={(e) => setOrgForm({ ...orgForm, username: e.target.value })}
                      className="rounded border border-[#DDDBDA] bg-white px-3 py-2 text-xs text-[#181818]"
                    />
                    <input
                      required
                      type="password"
                      placeholder="Password"
                      value={orgForm.password}
                      onChange={(e) => setOrgForm({ ...orgForm, password: e.target.value })}
                      className="rounded border border-[#DDDBDA] bg-white px-3 py-2 text-xs text-[#181818]"
                    />
                    <input
                      placeholder="Security Token"
                      value={orgForm.securityToken}
                      onChange={(e) => setOrgForm({ ...orgForm, securityToken: e.target.value })}
                      className="rounded border border-[#DDDBDA] bg-white px-3 py-2 text-xs text-[#181818]"
                    />
                  </div>
                )}

                <button
                  type="submit"
                  disabled={oauthStarting}
                  className="rounded bg-[#0176D3] px-4 py-2 text-xs font-semibold text-white hover:bg-[#014486] disabled:opacity-50"
                >
                  {orgForm.authMethod === 'OAUTH2'
                    ? oauthStarting
                      ? 'Waiting for Salesforce Login...'
                      : 'Login with Salesforce (OAuth 2.0)'
                    : 'Authenticate & Save Org'}
                </button>
                {orgMsg && <div className="text-xs font-semibold text-[#014486]">{orgMsg}</div>}
              </form>

              <div className="divide-y divide-[#E5E5E5] rounded border border-[#DDDBDA]">
                {orgs.map((o) => (
                  <div key={o.id} className="flex items-center justify-between px-3.5 py-2.5 text-xs">
                    <div>
                      <div className="font-semibold text-[#181818]">
                        {o.name}
                        <span className="ml-2 rounded bg-[#F3F3F3] px-1.5 py-0.5 text-[10px] font-bold text-[#706E6B]">
                          {o.auth_method}
                        </span>
                      </div>
                      <div className="text-[11px] text-[#706E6B]">{o.username || o.instance_url}</div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          o.connection_status === 'CONNECTED'
                            ? 'bg-[#DEF9F3] text-[#2E844A]'
                            : 'bg-[#FEDED8] text-[#BA0517]'
                        }`}
                      >
                        <CheckCircle2 className="h-3 w-3" /> {o.connection_status}
                      </span>
                      <button
                        onClick={async () => {
                          await api.deleteOrg(o.id);
                          loadAll();
                        }}
                        className="rounded p-1 text-[#706E6B] hover:bg-[#FEDED8] hover:text-[#BA0517]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Connect Git Repo / Create Pipeline */}
            <div className="space-y-4 rounded-lg border border-[#DDDBDA] bg-white p-5 shadow-xs">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded bg-[#2E844A] text-white">
                  <GitBranch className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-[#181818]">Git Repository Pipeline</h2>
                  <p className="text-xs text-[#706E6B]">
                    Connect GitHub, GitLab, or Bitbucket to initialize <code className="font-mono">main</code> and <code className="font-mono">env/*</code> branches.
                  </p>
                </div>
              </div>

              <form onSubmit={handleCreatePipeline} className="space-y-3 rounded border border-[#E5E5E5] bg-[#FAFAFA] p-4">
                <input
                  required
                  placeholder="Pipeline Name (e.g. Enterprise CRM)"
                  value={pipeForm.name}
                  onChange={(e) => setPipeForm({ ...pipeForm, name: e.target.value })}
                  className="w-full rounded border border-[#DDDBDA] bg-white px-3 py-2 text-xs text-[#181818]"
                />
                <select
                  value={pipeForm.template}
                  onChange={(e) =>
                    setPipeForm({ ...pipeForm, template: e.target.value as 'TWO_DEV' | 'FOUR_ENV' })
                  }
                  className="w-full rounded border border-[#DDDBDA] bg-white px-3 py-2 text-xs font-semibold text-[#181818]"
                >
                  <option value="TWO_DEV">2 Orgs: Dev Org 1 → Dev Org 2 (Target) — Free Dev Orgs</option>
                  <option value="FOUR_ENV">4 Orgs: Dev 1 → INT → UAT → Production</option>
                </select>
                <div className="grid grid-cols-2 gap-3">
                  <select
                    value={pipeForm.gitProvider}
                    onChange={(e) => setPipeForm({ ...pipeForm, gitProvider: e.target.value })}
                    className="rounded border border-[#DDDBDA] bg-white px-3 py-2 text-xs text-[#181818]"
                  >
                    <option value="GITHUB">GitHub</option>
                    <option value="AZURE">Azure DevOps</option>
                    <option value="GITLAB">GitLab</option>
                    <option value="BITBUCKET">Bitbucket</option>
                    <option value="LOCAL">Local Bare Repo</option>
                  </select>
                  <input
                    placeholder="Main branch (default: main)"
                    value={pipeForm.mainBranch}
                    onChange={(e) => setPipeForm({ ...pipeForm, mainBranch: e.target.value })}
                    className="rounded border border-[#DDDBDA] bg-white px-3 py-2 text-xs text-[#181818]"
                  />
                </div>
                {pipeForm.gitProvider !== 'LOCAL' && (
                  <>
                    <input
                      required
                      placeholder="https://github.com/your-org/salesforce-repo.git"
                      value={pipeForm.gitRepoUrl}
                      onChange={(e) => setPipeForm({ ...pipeForm, gitRepoUrl: e.target.value })}
                      className="w-full rounded border border-[#DDDBDA] bg-white px-3 py-2 font-mono text-xs text-[#181818]"
                    />
                    <input
                      type="password"
                      placeholder="Git Personal Access Token (PAT)"
                      value={pipeForm.gitToken}
                      onChange={(e) => setPipeForm({ ...pipeForm, gitToken: e.target.value })}
                      className="w-full rounded border border-[#DDDBDA] bg-white px-3 py-2 font-mono text-xs text-[#181818]"
                    />
                  </>
                )}
                <button
                  type="submit"
                  disabled={creatingPipeline}
                  className="rounded bg-[#2E844A] px-4 py-2 text-xs font-semibold text-white hover:bg-[#226838] disabled:opacity-50"
                >
                  {creatingPipeline ? 'Cloning Git Repo & Creating Pipeline...' : 'Create Pipeline & Initialize Git Branches'}
                </button>
                {pipeMsg && <div className="text-xs font-semibold text-[#2E844A]">{pipeMsg}</div>}
                {pipeError && (
                  <div className="rounded border border-[#BA0517]/30 bg-[#FEDED8]/50 p-2.5 text-xs font-semibold text-[#BA0517]">
                    {pipeError}
                  </div>
                )}
              </form>
            </div>
          </div>
        )}
      </main>

      {/* Create User Story Modal */}
      {newStoryEnvId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#032D60]/40 p-4 backdrop-blur-[1px]">
          <div className="w-full max-w-md overflow-hidden rounded-lg border border-[#DDDBDA] bg-white shadow-2xl">
            <div className="border-b border-[#E5E5E5] bg-[#F3F3F3] px-5 py-3.5">
              <h2 className="text-base font-bold text-[#181818]">New Odapoc User Story</h2>
              <p className="text-xs text-[#706E6B]">
                Environment: <strong>{envMap.get(newStoryEnvId)?.name}</strong> • Cuts feature branch from <code className="font-mono">main</code>.
              </p>
            </div>
            <form onSubmit={handleCreateStory} className="space-y-3 p-5">
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#444444]">Story Key</label>
                <input
                  required
                  placeholder="e.g. US-104"
                  value={storyForm.storyKey}
                  onChange={(e) => setStoryForm({ ...storyForm, storyKey: e.target.value })}
                  className="w-full rounded border border-[#DDDBDA] bg-white px-3 py-2 font-mono text-xs text-[#181818]"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#444444]">Title</label>
                <input
                  required
                  placeholder="e.g. Add Account Revenue Flow"
                  value={storyForm.title}
                  onChange={(e) => setStoryForm({ ...storyForm, title: e.target.value })}
                  className="w-full rounded border border-[#DDDBDA] bg-white px-3 py-2 text-xs text-[#181818]"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#444444]">Description</label>
                <textarea
                  rows={3}
                  placeholder="Acceptance criteria / notes..."
                  value={storyForm.description}
                  onChange={(e) => setStoryForm({ ...storyForm, description: e.target.value })}
                  className="w-full rounded border border-[#DDDBDA] bg-white px-3 py-2 text-xs text-[#181818]"
                />
              </div>
              <div className="flex justify-end gap-2 border-t border-[#E5E5E5] pt-3">
                <button
                  type="button"
                  onClick={() => navigate('/pipeline')}
                  className="rounded border border-[#DDDBDA] bg-white px-4 py-2 text-xs font-semibold text-[#444444]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creatingStory}
                  className="rounded bg-[#0176D3] px-4 py-2 text-xs font-semibold text-white hover:bg-[#014486] disabled:opacity-50"
                >
                  {creatingStory ? 'Creating...' : 'Save User Story'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Create Promotion Modal */}
      {promoModalCfg && selectedPipeline && (
        <CreatePromotionModal
          pipelineId={selectedPipeline.id}
          environments={selectedPipeline.environments}
          initialSourceEnvId={promoModalCfg.sourceEnvId}
          initialTargetEnvId={promoModalCfg.targetEnvId}
          initialBackPromotion={promoModalCfg.isBackPromotion}
          onClose={() => navigate('/pipeline')}
          onCreated={(promotionId, jobId) => {
            if (jobId) setActiveJobId(jobId);
            navigate(`/promotions/${encodeURIComponent(promotionId)}`);
            loadAll();
          }}
        />
      )}

      {/* Promotion Detail Modal */}
      {activePromoId && (
        <PromotionDetailModal
          promotionId={activePromoId}
          activeJobLogs={activeJobId ? jobLogsById[activeJobId] || [] : []}
          gitRepoUrl={selectedPipeline?.git_repo_url}
          gitProvider={selectedPipeline?.git_provider}
          onClose={() => navigate('/promotions')}
          onJobStarted={(jobId) => setActiveJobId(jobId)}
          onRefresh={loadAll}
          onOpenBranch={(branch) => navigate(`/branches?branch=${encodeURIComponent(branch)}`)}
        />
      )}
    </div>
  );
}
export default App;
