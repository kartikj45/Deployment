import React, { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, GitMerge, X } from 'lucide-react';
import { api } from '../api';
import { Environment, UserStory } from '../types';

interface CreatePromotionModalProps {
  pipelineId: string;
  environments: Environment[];
  initialSourceEnvId: string;
  initialTargetEnvId: string;
  initialBackPromotion: boolean;
  onClose: () => void;
  onCreated: (promotionId: string, jobId: string | null) => void;
}

export const CreatePromotionModal: React.FC<CreatePromotionModalProps> = ({
  pipelineId,
  environments,
  initialSourceEnvId,
  initialTargetEnvId,
  initialBackPromotion,
  onClose,
  onCreated,
}) => {
  const [sourceEnvId, setSourceEnvId] = useState(initialSourceEnvId);
  const [targetEnvId, setTargetEnvId] = useState(initialTargetEnvId);
  const [isBackPromotion, setIsBackPromotion] = useState(initialBackPromotion);
  const [testLevel, setTestLevel] = useState<'NoTestRun' | 'RunLocalTests' | 'RunAllTestsInOrg'>('NoTestRun');
  const [name, setName] = useState('');
  const [eligible, setEligible] = useState<UserStory[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!sourceEnvId || !targetEnvId || sourceEnvId === targetEnvId) {
      setEligible([]);
      return;
    }
    setLoading(true);
    api
      .getEligibleStories({ pipelineId, sourceEnvId, targetEnvId, isBackPromotion })
      .then((stories) => {
        setEligible(stories);
        setSelectedIds(stories.map((s) => s.id));
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [pipelineId, sourceEnvId, targetEnvId, isBackPromotion]);

  const toggle = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const moveOrder = (id: string, dir: -1 | 1) => {
    const idx = selectedIds.indexOf(id);
    if (idx === -1) return;
    const swapIdx = idx + dir;
    if (swapIdx < 0 || swapIdx >= selectedIds.length) return;
    const next = [...selectedIds];
    [next[idx], next[swapIdx]] = [next[swapIdx], next[idx]];
    setSelectedIds(next);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (selectedIds.length === 0) {
      setError('Select at least one User Story to combine into the Promotion Branch.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await api.createPromotion({
        pipelineId,
        name: name.trim() || undefined,
        sourceEnvId,
        targetEnvId,
        userStoryIds: selectedIds,
        isBackPromotion,
        testLevel,
        autoMerge: true,
      });
      onCreated(res.promotion.id, res.jobId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#032D60]/40 p-4 backdrop-blur-[1px]">
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-lg border border-[#DDDBDA] bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#E5E5E5] bg-[#F3F3F3] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded bg-[#0176D3] text-white">
              <GitMerge className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-base font-bold text-[#181818]">
                {isBackPromotion ? 'New Back-Promotion' : 'New Odapoc Promotion'}
              </h2>
              <p className="text-xs text-[#706E6B]">
                Select & order User Stories to combine into a Git Promotion Branch off the target environment.
              </p>
            </div>
          </div>
          <button onClick={onClose} className="rounded p-1.5 text-[#706E6B] hover:bg-[#E5E5E5] hover:text-[#181818]">
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#444444]">Source Environment</label>
                <select
                  value={sourceEnvId}
                  onChange={(e) => setSourceEnvId(e.target.value)}
                  className="w-full rounded border border-[#DDDBDA] bg-white px-3 py-2 text-xs text-[#181818] focus:border-[#0176D3] focus:outline-none"
                >
                  {environments.map((env) => (
                    <option key={env.id} value={env.id}>
                      {env.name} ({env.git_branch})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#444444]">Destination Environment</label>
                <select
                  value={targetEnvId}
                  onChange={(e) => setTargetEnvId(e.target.value)}
                  className="w-full rounded border border-[#DDDBDA] bg-white px-3 py-2 text-xs text-[#181818] focus:border-[#0176D3] focus:outline-none"
                >
                  {environments.map((env) => (
                    <option key={env.id} value={env.id}>
                      {env.name} ({env.git_branch})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-2">
                <label className="mb-1 block text-xs font-semibold text-[#444444]">Promotion Name (Optional)</label>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Sprint 14 Release"
                  className="w-full rounded border border-[#DDDBDA] bg-white px-3 py-2 text-xs text-[#181818] focus:border-[#0176D3] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#444444]">Apex Test Level</label>
                <select
                  value={testLevel}
                  onChange={(e) => setTestLevel(e.target.value as 'NoTestRun' | 'RunLocalTests' | 'RunAllTestsInOrg')}
                  className="w-full rounded border border-[#DDDBDA] bg-white px-3 py-2 text-xs text-[#181818] focus:border-[#0176D3] focus:outline-none"
                >
                  <option value="NoTestRun">NoTestRun</option>
                  <option value="RunLocalTests">RunLocalTests</option>
                  <option value="RunAllTestsInOrg">RunAllTestsInOrg</option>
                </select>
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs font-medium text-[#444444]">
              <input
                type="checkbox"
                checked={isBackPromotion}
                onChange={(e) => setIsBackPromotion(e.target.checked)}
                className="rounded border-[#DDDBDA] text-[#0176D3]"
              />
              Back-Promotion (sync deployed User Stories from upper branch down to sandbox)
            </label>

            <div>
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs font-bold text-[#181818]">
                  User Stories Ahead ({eligible.length})
                </span>
                <span className="text-[11px] text-[#706E6B]">
                  Merge order follows priority (#1, #2...)
                </span>
              </div>

              <div className="max-h-56 divide-y divide-[#E5E5E5] overflow-y-auto rounded border border-[#DDDBDA] bg-white">
                {loading ? (
                  <div className="p-4 text-center text-xs text-[#706E6B]">Checking Git branch ancestry...</div>
                ) : eligible.length === 0 ? (
                  <div className="p-4 text-center text-xs text-[#706E6B]">
                    No unmerged User Stories found between these environments.
                  </div>
                ) : (
                  eligible.map((st) => {
                    const orderIdx = selectedIds.indexOf(st.id);
                    const checked = orderIdx !== -1;
                    return (
                      <div key={st.id} className="flex items-center justify-between gap-3 px-3 py-2.5 hover:bg-[#F3F3F3]/50">
                        <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggle(st.id)}
                            className="rounded border-[#DDDBDA] text-[#0176D3]"
                          />
                          <span className="rounded bg-[#EEF4FF] px-1.5 py-0.5 font-mono text-[11px] font-bold text-[#014486]">
                            {st.story_key}
                          </span>
                          <span className="truncate text-xs font-medium text-[#181818]">{st.title}</span>
                          <span className="ml-auto font-mono text-[11px] text-[#0176D3]">
                            {st.feature_branch}
                          </span>
                        </label>
                        {checked && (
                          <div className="flex items-center gap-1">
                            <span className="text-[11px] font-semibold text-[#706E6B]">#{orderIdx + 1}</span>
                            <button
                              type="button"
                              onClick={() => moveOrder(st.id, -1)}
                              className="rounded p-1 text-[#706E6B] hover:bg-[#E5E5E5] hover:text-[#181818]"
                            >
                              <ArrowUp className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => moveOrder(st.id, 1)}
                              className="rounded p-1 text-[#706E6B] hover:bg-[#E5E5E5] hover:text-[#181818]"
                            >
                              <ArrowDown className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {error && (
              <div className="rounded border border-[#BA0517]/30 bg-[#FEDED8] p-3 text-xs text-[#BA0517]">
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
              disabled={submitting || selectedIds.length === 0}
              className="rounded bg-[#0176D3] px-4 py-2 text-xs font-semibold text-white hover:bg-[#014486] disabled:opacity-50"
            >
              {submitting ? 'Creating & Merging...' : 'Create Promotion & Merge'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
