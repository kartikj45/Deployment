import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  BookmarkCheck,
  FileCode2,
  GitBranch,
  GitCommit,
  Layers,
  UploadCloud,
} from 'lucide-react';
import { api } from '../api';
import { Environment, UserStoryDetail } from '../types';
import { SalesforcePath } from './SalesforcePath';

import { BranchLink } from './BranchLink';

interface UserStoryRecordViewProps {
  storyId: string;
  env?: Environment;
  gitRepoUrl?: string;
  gitProvider?: string;
  onBack: () => void;
  onOpenCommit: (story: UserStoryDetail) => void;
  onOpenBranch: (branch: string) => void;
}

export const UserStoryRecordView: React.FC<UserStoryRecordViewProps> = ({
  storyId,
  env,
  gitRepoUrl,
  gitProvider,
  onBack,
  onOpenCommit,
  onOpenBranch,
}) => {
  const [story, setStory] = useState<UserStoryDetail | null>(null);
  const [subTab, setSubTab] = useState<'DETAILS' | 'METADATA' | 'DIFF'>('METADATA');

  useEffect(() => {
    const load = () => {
      api.getUserStoryDetail(storyId).then(setStory).catch(() => {});
    };
    load();
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  }, [storyId]);

  if (!story) {
    return (
      <div className="rounded-lg border border-[#DDDBDA] bg-white p-8 text-center text-sm text-[#706E6B]">
        Loading User Story record...
      </div>
    );
  }

  const pathSteps = [
    { key: 'DRAFT', label: 'Draft' },
    { key: 'READY', label: 'Committed / Ready' },
    { key: 'PROMOTED', label: 'Promoted' },
  ];

  return (
    <div className="space-y-4">
      {/* Breadcrumb */}
      <button
        onClick={onBack}
        className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0176D3] hover:underline"
      >
        <ArrowLeft className="h-3.5 w-3.5" /> Back to User Stories
      </button>

      {/* Salesforce Lightning Highlights Panel */}
      <div className="rounded-lg border border-[#DDDBDA] bg-white shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#E5E5E5] bg-[#F3F3F3]/60 px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-md bg-[#0176D3] text-white shadow-xs">
              <BookmarkCheck className="h-5 w-5" />
            </div>
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#706E6B]">
                Odapoc User Story
              </div>
              <h2 className="text-lg font-bold text-[#181818]">
                {story.story_key} — {story.title}
              </h2>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => onOpenCommit(story)}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#0176D3] px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-[#014486]"
            >
              <UploadCloud className="h-4 w-4" /> Commit Changes
            </button>
          </div>
        </div>

        {/* Highlights Key Fields Row */}
        <div className="grid grid-cols-2 gap-4 px-5 py-3 text-xs md:grid-cols-5">
          <div>
            <div className="text-[#706E6B]">Status</div>
            <div className="mt-0.5 font-semibold text-[#181818]">{story.status}</div>
          </div>
          <div>
            <div className="text-[#706E6B]">Environment</div>
            <div className="mt-0.5 font-semibold text-[#0176D3]">
              {story.environment_name || env?.name}
            </div>
          </div>
          <div>
            <div className="text-[#706E6B]">Feature Branch</div>
            <div className="mt-0.5">
              <BranchLink
                branch={story.feature_branch}
                gitRepoUrl={gitRepoUrl}
                gitProvider={gitProvider}
                onOpenBranch={onOpenBranch}
                className="text-xs text-[#181818]"
              />
            </div>
          </div>
          <div>
            <div className="text-[#706E6B]">Developer</div>
            <div className="mt-0.5 font-semibold text-[#181818]">{story.developer}</div>
          </div>
          <div>
            <div className="text-[#706E6B]">Latest Commit</div>
            <div className="mt-0.5 font-mono text-[#444444]">
              {story.latest_commit_sha ? story.latest_commit_sha.slice(0, 7) : 'Not committed'}
            </div>
          </div>
        </div>
      </div>

      {/* Salesforce Path */}
      <SalesforcePath steps={pathSteps} currentKey={story.status} />

      {/* Record Sub-Tabs */}
      <div className="rounded-lg border border-[#DDDBDA] bg-white shadow-xs">
        <div className="flex border-b border-[#E5E5E5] px-4">
          {[
            { id: 'METADATA', label: `User Story Metadata (${story.metadata.length})`, icon: Layers },
            { id: 'DIFF', label: `Git Diff vs Main (${story.diffFiles.length})`, icon: GitCommit },
            { id: 'DETAILS', label: 'Details', icon: FileCode2 },
          ].map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                onClick={() => setSubTab(t.id as 'DETAILS' | 'METADATA' | 'DIFF')}
                className={`flex items-center gap-1.5 border-b-2 px-4 py-3 text-xs font-semibold ${
                  subTab === t.id
                    ? 'border-[#0176D3] text-[#0176D3]'
                    : 'border-transparent text-[#706E6B] hover:text-[#181818]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>

        <div className="p-5">
          {subTab === 'METADATA' && (
            <div className="overflow-hidden rounded-md border border-[#DDDBDA]">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#F3F3F3] text-[#444444]">
                  <tr>
                    <th className="p-2.5 font-semibold">Action</th>
                    <th className="p-2.5 font-semibold">Metadata Type</th>
                    <th className="p-2.5 font-semibold">API Name</th>
                    <th className="p-2.5 font-semibold">SFDX File Path</th>
                    <th className="p-2.5 font-semibold">Commit</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5E5E5]">
                  {story.metadata.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="p-6 text-center text-[#706E6B]">
                        No metadata committed yet. Click <strong>Commit Changes</strong> above to retrieve components from Salesforce.
                      </td>
                    </tr>
                  ) : (
                    story.metadata.map((m) => (
                      <tr key={m.id} className="hover:bg-[#F3F3F3]/50">
                        <td className="p-2.5">
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                              m.action === 'DELETE'
                                ? 'bg-[#FEDED8] text-[#BA0517]'
                                : m.action === 'SELECTIVE_COMMIT'
                                  ? 'bg-[#EEF4FF] text-[#014486]'
                                  : m.action === 'ADD'
                                    ? 'bg-[#DEF9F3] text-[#2E844A]'
                                    : 'bg-[#EEF4FF] text-[#0176D3]'
                            }`}
                          >
                            {m.action === 'SELECTIVE_COMMIT' ? 'SELECTIVE COMMIT' : m.action}
                          </span>
                        </td>
                        <td className="p-2.5 font-mono text-[#014486]">{m.metadata_type}</td>
                        <td className="p-2.5 font-medium text-[#181818]">{m.api_name}</td>
                        <td className="p-2.5 font-mono text-[#706E6B]">{m.file_path}</td>
                        <td className="p-2.5 font-mono text-[#706E6B]">
                          {m.commit_sha ? m.commit_sha.slice(0, 7) : '-'}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          {subTab === 'DIFF' && (
            <div className="overflow-hidden rounded-md border border-[#DDDBDA]">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#F3F3F3] text-[#444444]">
                  <tr>
                    <th className="w-24 p-2.5 font-semibold">Git Status</th>
                    <th className="p-2.5 font-semibold">Changed File Path (vs origin/main)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5E5E5]">
                  {story.diffFiles.length === 0 ? (
                    <tr>
                      <td colSpan={2} className="p-6 text-center text-[#706E6B]">
                        No diff found between <code className="font-mono">main</code> and{' '}
                        <code className="font-mono">{story.feature_branch}</code>.
                      </td>
                    </tr>
                  ) : (
                    story.diffFiles.map((d, i) => (
                      <tr key={i} className="hover:bg-[#F3F3F3]/50">
                        <td className="p-2.5 font-mono font-bold text-[#0176D3]">{d.status}</td>
                        <td className="p-2.5 font-mono text-[#181818]">{d.filePath}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          {subTab === 'DETAILS' && (
            <div className="grid grid-cols-1 gap-4 text-xs md:grid-cols-2">
              <div className="border-b border-[#E5E5E5] pb-2">
                <div className="text-[#706E6B]">User Story Reference</div>
                <div className="mt-1 font-medium text-[#181818]">{story.story_key}</div>
              </div>
              <div className="border-b border-[#E5E5E5] pb-2">
                <div className="text-[#706E6B]">Title</div>
                <div className="mt-1 font-medium text-[#181818]">{story.title}</div>
              </div>
              <div className="border-b border-[#E5E5E5] pb-2 md:col-span-2">
                <div className="text-[#706E6B]">Description</div>
                <div className="mt-1 text-[#181818]">{story.description || '—'}</div>
              </div>
              <div className="border-b border-[#E5E5E5] pb-2">
                <div className="text-[#706E6B]">Base Commit SHA (main)</div>
                <div className="mt-1 font-mono text-[#444444]">{story.base_commit_sha || '—'}</div>
              </div>
              <div className="border-b border-[#E5E5E5] pb-2">
                <div className="text-[#706E6B]">Latest Feature Commit SHA</div>
                <div className="mt-1 font-mono text-[#444444]">{story.latest_commit_sha || '—'}</div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
