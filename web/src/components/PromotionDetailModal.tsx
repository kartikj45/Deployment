import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  GitBranch,
  GitMerge,
  Play,
  Rocket,
  ShieldCheck,
  Terminal,
  X,
} from 'lucide-react';
import { api } from '../api';
import { Promotion } from '../types';
import { ConflictResolverModal } from './ConflictResolverModal';
import { SalesforcePath } from './SalesforcePath';
import { BranchLink } from './BranchLink';

interface PromotionDetailModalProps {
  promotionId: string;
  activeJobLogs: string[];
  gitRepoUrl?: string;
  gitProvider?: string;
  onClose: () => void;
  onJobStarted: (jobId: string) => void;
  onRefresh: () => void;
  onOpenBranch: (branch: string) => void;
}

export const PromotionDetailModal: React.FC<PromotionDetailModalProps> = ({
  promotionId,
  activeJobLogs,
  gitRepoUrl,
  gitProvider,
  onClose,
  onJobStarted,
  onRefresh,
  onOpenBranch,
}) => {
  const [promo, setPromo] = useState<Promotion | null>(null);
  const [showConflictModal, setShowConflictModal] = useState(false);
  const [xmlTab, setXmlTab] = useState<'COMPONENTS' | 'PACKAGE' | 'DESTRUCTIVE'>('COMPONENTS');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    api
      .getPromotionDetail(promotionId)
      .then(setPromo)
      .catch((e) => setError(e.message));
  };

  useEffect(() => {
    load();
    const timer = setInterval(load, 2500);
    return () => clearInterval(timer);
  }, [promotionId]);

  if (!promo) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#032D60]/40 p-4">
        <div className="rounded-lg border border-[#DDDBDA] bg-white px-6 py-4 text-sm text-[#444444] shadow-xl">
          Loading Promotion record...
        </div>
      </div>
    );
  }

  const runAction = async (fn: () => Promise<{ jobId: string }>) => {
    setBusy(true);
    setError(null);
    try {
      const { jobId } = await fn();
      onJobStarted(jobId);
      load();
      onRefresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const unresolvedConflicts = (promo.conflicts || []).filter((c) => c.status === 'UNRESOLVED');
  const isJobRunning = (promo.jobs || []).some((j) => j.status === 'RUNNING' || j.status === 'QUEUED');

  const latestJobLogs =
    activeJobLogs.length > 0
      ? activeJobLogs
      : promo.jobs?.[0]?.logs_json
        ? (JSON.parse(promo.jobs[0].logs_json) as string[])
        : [];

  const canDeploy = !isJobRunning && ['MERGED', 'VALIDATED', 'FAILED'].includes(promo.status);

  const pathSteps = [
    { key: 'DRAFT', label: 'Draft' },
    { key: 'MERGING', label: 'Merging Branches' },
    ...(promo.status === 'CONFLICT' ? [{ key: 'CONFLICT', label: 'Merge Conflicts' }] : []),
    { key: 'MERGED', label: 'Branch Ready' },
    { key: 'VALIDATED', label: 'Validated' },
    { key: 'COMPLETED', label: 'Completed' },
  ];

  const mappedPathKey =
    promo.status === 'VALIDATING'
      ? 'MERGED'
      : promo.status === 'DEPLOYING'
        ? 'VALIDATED'
        : promo.status === 'FAILED'
          ? 'MERGED'
          : promo.status;

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-[#032D60]/40 p-4 backdrop-blur-[1px]">
      <div className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-lg border border-[#DDDBDA] bg-[#F3F3F3] shadow-2xl">
        {/* SLDS Highlights Header */}
        <div className="border-b border-[#DDDBDA] bg-white px-5 py-4">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-md bg-[#7F8DE1] text-white">
                <GitMerge className="h-5 w-5" />
              </div>
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[#706E6B]">
                  Odapoc Promotion {promo.is_back_promotion ? '• Back-Promotion' : ''}
                </div>
                <div className="flex items-center gap-2.5">
                  <h2 className="text-lg font-bold text-[#181818]">
                    {promo.promotion_key} — {promo.name}
                  </h2>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                      promo.status === 'COMPLETED'
                        ? 'bg-[#DEF9F3] text-[#2E844A]'
                        : promo.status === 'CONFLICT'
                          ? 'bg-[#FEF0DF] text-[#A96404]'
                          : promo.status === 'FAILED'
                            ? 'bg-[#FEDED8] text-[#BA0517]'
                            : 'bg-[#EEF4FF] text-[#014486]'
                    }`}
                  >
                    {promo.status}
                  </span>
                </div>
              </div>
            </div>
            <button onClick={onClose} className="rounded p-1.5 text-[#706E6B] hover:bg-[#F3F3F3] hover:text-[#181818]">
              <X className="h-5 w-5" />
            </button>
          </div>

          <div className="mt-3 grid grid-cols-2 gap-3 border-t border-[#F3F3F3] pt-3 text-xs md:grid-cols-4">
            <div>
              <div className="text-[#706E6B]">Route</div>
              <div className="mt-0.5 font-semibold text-[#181818]">
                {promo.source_env_name} → {promo.target_env_name}
              </div>
            </div>
            <div>
              <div className="text-[#706E6B]">Promotion Branch</div>
              <div className="mt-0.5">
                <BranchLink
                  branch={promo.promotion_branch}
                  gitRepoUrl={gitRepoUrl}
                  gitProvider={gitProvider}
                  onOpenBranch={(b) => {
                    onClose();
                    onOpenBranch(b);
                  }}
                />
              </div>
            </div>
            <div>
              <div className="text-[#706E6B]">Test Level</div>
              <div className="mt-0.5 font-semibold text-[#181818]">{promo.test_level}</div>
            </div>
            <div>
              <div className="text-[#706E6B]">SF Async Deploy ID</div>
              <div className="mt-0.5 font-mono font-semibold text-[#2E844A]">
                {promo.sf_deploy_id || '—'}
              </div>
            </div>
          </div>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
          {/* Salesforce Path */}
          <SalesforcePath steps={pathSteps} currentKey={mappedPathKey} errorKey="CONFLICT" />

          {/* Conflict Banner */}
          {promo.status === 'CONFLICT' && unresolvedConflicts.length > 0 && (
            <div className="flex items-center justify-between gap-4 rounded-lg border border-[#FE9339] bg-[#FEF0DF] p-4">
              <div className="flex items-center gap-3">
                <AlertTriangle className="h-6 w-6 shrink-0 text-[#A96404]" />
                <div>
                  <h3 className="text-sm font-bold text-[#704300]">
                    {unresolvedConflicts.length} Merge Conflict(s) Detected
                  </h3>
                  <p className="text-xs text-[#704300]">
                    Non-overlapping Profile/Label XML changes were auto-resolved. Resolve remaining code conflicts online.
                  </p>
                </div>
              </div>
              <button
                onClick={() => setShowConflictModal(true)}
                className="shrink-0 rounded bg-[#FE9339] px-4 py-2 text-xs font-bold text-white hover:bg-[#DD7A01]"
              >
                Resolve Conflicts Online
              </button>
            </div>
          )}

          {error && (
            <div className="rounded border border-[#BA0517]/30 bg-[#FEDED8] p-3 text-xs font-medium text-[#BA0517]">
              {error}
            </div>
          )}

          {/* Odapoc Action Buttons */}
          <div className="flex flex-wrap items-center gap-2.5 rounded-lg border border-[#DDDBDA] bg-white p-3.5">
            <button
              disabled={busy || isJobRunning}
              onClick={() => runAction(() => api.mergePromotion(promo.id))}
              className="flex items-center gap-1.5 rounded border border-[#DDDBDA] bg-white px-3.5 py-2 text-xs font-semibold text-[#181818] hover:bg-[#F3F3F3] disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5 text-[#0176D3]" />
              Rebuild / Merge Promotion Branch
            </button>

            <button
              disabled={busy || !canDeploy}
              onClick={() => runAction(() => api.validatePromotion(promo.id))}
              className="flex items-center gap-1.5 rounded border border-[#0176D3] bg-[#EEF4FF] px-3.5 py-2 text-xs font-semibold text-[#014486] hover:bg-[#DCEAFE] disabled:opacity-40"
            >
              <ShieldCheck className="h-4 w-4 text-[#0176D3]" />
              Validate Changes (Dry-Run)
            </button>

            <button
              disabled={busy || !canDeploy}
              onClick={() => runAction(() => api.deployPromotion(promo.id))}
              className="flex items-center gap-1.5 rounded bg-[#2E844A] px-4 py-2 text-xs font-semibold text-white hover:bg-[#226838] disabled:opacity-40"
            >
              <Rocket className="h-4 w-4" />
              Deploy to {promo.target_env_name} & Merge Git Branch
            </button>
          </div>

          {/* Related List: Combined User Stories */}
          <div className="rounded-lg border border-[#DDDBDA] bg-white p-4">
            <h3 className="mb-2.5 text-xs font-bold uppercase tracking-wider text-[#444444]">
              User Stories in Promotion ({promo.stories?.length || 0})
            </h3>
            <div className="divide-y divide-[#E5E5E5] rounded border border-[#DDDBDA]">
              {(promo.stories || []).map((st) => (
                <div key={st.id} className="flex items-center justify-between px-4 py-2.5 text-xs">
                  <div className="flex items-center gap-3">
                    <span className="font-semibold text-[#706E6B]">#{st.merge_order}</span>
                    <span className="font-mono font-bold text-[#0176D3]">{st.story_key}</span>
                    <span className="font-medium text-[#181818]">{st.title}</span>
                  </div>
                  <div className="flex items-center gap-3">
                    <BranchLink
                      branch={st.feature_branch}
                      gitRepoUrl={gitRepoUrl}
                      gitProvider={gitProvider}
                      onOpenBranch={(b) => {
                        onClose();
                        onOpenBranch(b);
                      }}
                      showIcon={false}
                    />
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                        st.merge_status === 'MERGED'
                          ? 'bg-[#DEF9F3] text-[#2E844A]'
                          : st.merge_status === 'CONFLICT'
                            ? 'bg-[#FEF0DF] text-[#A96404]'
                            : 'bg-[#F3F3F3] text-[#706E6B]'
                      }`}
                    >
                      {st.merge_status === 'MERGED' && <CheckCircle2 className="h-3 w-3" />}
                      {st.merge_status}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Delta Package Card */}
          {promo.deltaSummary && (
            <div className="rounded-lg border border-[#DDDBDA] bg-white p-4">
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-bold uppercase tracking-wider text-[#444444]">
                  Git Delta Deployment Package ({promo.deltaSummary.totalAddedOrModified} Selective/Modify,{' '}
                  {promo.deltaSummary.totalDeleted} Delete)
                </h3>
                <div className="flex gap-1 rounded border border-[#DDDBDA] bg-[#F3F3F3] p-0.5 text-xs">
                  <button
                    onClick={() => setXmlTab('COMPONENTS')}
                    className={`rounded px-2.5 py-1 font-semibold ${
                      xmlTab === 'COMPONENTS' ? 'bg-white text-[#0176D3] shadow-2xs' : 'text-[#706E6B]'
                    }`}
                  >
                    Components
                  </button>
                  <button
                    onClick={() => setXmlTab('PACKAGE')}
                    className={`rounded px-2.5 py-1 font-semibold ${
                      xmlTab === 'PACKAGE' ? 'bg-white text-[#0176D3] shadow-2xs' : 'text-[#706E6B]'
                    }`}
                  >
                    package.xml
                  </button>
                  {promo.deltaSummary.destructiveXml && (
                    <button
                      onClick={() => setXmlTab('DESTRUCTIVE')}
                      className={`rounded px-2.5 py-1 font-semibold ${
                        xmlTab === 'DESTRUCTIVE' ? 'bg-white text-[#BA0517] shadow-2xs' : 'text-[#706E6B]'
                      }`}
                    >
                      destructiveChangesPost.xml
                    </button>
                  )}
                </div>
              </div>

              <div className="max-h-56 overflow-auto rounded border border-[#DDDBDA]">
                {xmlTab === 'COMPONENTS' ? (
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#F3F3F3] text-[#444444]">
                      <tr>
                        <th className="p-2.5 font-semibold">Action</th>
                        <th className="p-2.5 font-semibold">Metadata Type</th>
                        <th className="p-2.5 font-semibold">API Name</th>
                        <th className="p-2.5 font-semibold">Git File Path</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E5E5E5]">
                      {promo.deltaSummary.components.map((c, i) => (
                        <tr key={i}>
                          <td className="p-2.5">
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                c.action === 'DELETE'
                                  ? 'bg-[#FEDED8] text-[#BA0517]'
                                  : c.action === 'SELECTIVE_COMMIT'
                                    ? 'bg-[#EEF4FF] text-[#014486]'
                                    : c.action === 'ADD'
                                      ? 'bg-[#DEF9F3] text-[#2E844A]'
                                      : 'bg-[#EEF4FF] text-[#0176D3]'
                              }`}
                            >
                              {c.action === 'SELECTIVE_COMMIT' ? 'SELECTIVE COMMIT' : c.action}
                            </span>
                          </td>
                          <td className="p-2.5 font-mono text-[#014486]">{c.metadataType}</td>
                          <td className="p-2.5 font-medium text-[#181818]">{c.member}</td>
                          <td className="p-2.5 font-mono text-[#706E6B]">{c.filePath}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <pre className="bg-[#FAFAFA] p-3 font-mono text-xs text-[#181818]">
                    {xmlTab === 'PACKAGE'
                      ? promo.deltaSummary.packageXml
                      : promo.deltaSummary.destructiveXml}
                  </pre>
                )}
              </div>
            </div>
          )}

          {/* Worker Execution Logs */}
          <div className="rounded-lg border border-[#DDDBDA] bg-white p-4">
            <h3 className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#444444]">
              <Terminal className="h-3.5 w-3.5 text-[#0176D3]" /> Deployment & Git Execution Logs
            </h3>
            <div className="max-h-48 overflow-y-auto rounded border border-[#181818] bg-[#16325C] p-3 font-mono text-xs text-[#E5F7EF]">
              {latestJobLogs.length === 0 ? (
                <span className="text-slate-300">No execution logs yet.</span>
              ) : (
                latestJobLogs.map((line, i) => (
                  <div key={i} className="leading-relaxed">
                    {line}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>

      {showConflictModal && promo.conflicts && (
        <ConflictResolverModal
          promotionKey={promo.promotion_key}
          conflicts={promo.conflicts}
          onClose={() => setShowConflictModal(false)}
          onSubmitResolutions={async (resolutions) => {
            const { jobId } = await api.resolveConflicts(promo.id, resolutions);
            setShowConflictModal(false);
            onJobStarted(jobId);
            load();
            onRefresh();
          }}
        />
      )}
    </div>
  );
};
