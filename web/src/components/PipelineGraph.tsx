import React, { useMemo } from 'react';
import {
  ReactFlow,
  Background,
  Controls,
  Edge,
  EdgeLabelRenderer,
  EdgeProps,
  getBezierPath,
  Handle,
  Node,
  NodeProps,
  Position,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { ArrowDownLeft, ArrowUpRight, Cloud, GitBranch, Plus } from 'lucide-react';
import { Environment, Org, Pipeline, PipelineConnection } from '../types';

import { BranchLink } from './BranchLink';

interface PipelineGraphProps {
  pipeline: Pipeline;
  orgs: Org[];
  gitRepoUrl?: string;
  gitProvider?: string;
  onPromoteClick: (sourceEnvId: string, targetEnvId: string, isBackPromotion: boolean) => void;
  onNewStoryClick: (envId: string) => void;
  onChangeEnvOrg: (envId: string, orgId: string | null) => void;
  onOpenBranch: (branch: string) => void;
}

type EnvNodeData = {
  env: Environment;
  orgs: Org[];
  gitRepoUrl?: string;
  gitProvider?: string;
  onNewStoryClick: (envId: string) => void;
  onChangeEnvOrg: (envId: string, orgId: string | null) => void;
  onOpenBranch: (branch: string) => void;
};

function EnvironmentNode({ data }: NodeProps<Node<EnvNodeData>>) {
  const { env, orgs, onNewStoryClick, onChangeEnvOrg } = data;

  const topAccent =
    env.env_type === 'PROD'
      ? 'border-t-[#BA0517]'
      : env.env_type === 'UAT'
        ? 'border-t-[#FE9339]'
        : env.env_type === 'INT'
          ? 'border-t-[#0176D3]'
          : 'border-t-[#2E844A]';

  const badgeStyle =
    env.env_type === 'PROD'
      ? 'bg-[#FEDED8] text-[#BA0517]'
      : env.env_type === 'UAT'
        ? 'bg-[#FEF0DF] text-[#A96404]'
        : env.env_type === 'INT'
          ? 'bg-[#EEF4FF] text-[#014486]'
          : 'bg-[#DEF9F3] text-[#2E844A]';

  return (
    <div
      className={`w-68 rounded-lg border border-[#DDDBDA] border-t-4 ${topAccent} bg-white p-3.5 shadow-sm transition hover:shadow-md`}
    >
      <Handle type="target" position={Position.Left} className="!h-2.5 !w-2.5 !border-white !bg-[#0176D3]" />
      <div className="flex items-start justify-between gap-2">
        <div>
          <span className={`inline-block rounded px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${badgeStyle}`}>
            {env.env_type}
          </span>
          <h3 className="mt-1 text-sm font-bold text-[#181818]">{env.name}</h3>
        </div>
        {env.env_type !== 'PROD' && (
          <button
            onClick={() => onNewStoryClick(env.id)}
            title="Create User Story in this Environment"
            className="flex items-center gap-1 rounded border border-[#DDDBDA] bg-white px-2 py-1 text-[11px] font-semibold text-[#0176D3] hover:bg-[#EEF4FF]"
          >
            <Plus className="h-3 w-3" /> User Story
          </button>
        )}
      </div>

      <div className="mt-3 space-y-2 border-t border-[#F3F3F3] pt-2.5 text-xs">
        <div className="flex items-center gap-1.5 truncate">
          <BranchLink
            branch={env.git_branch}
            gitRepoUrl={data.gitRepoUrl}
            gitProvider={data.gitProvider}
            onOpenBranch={data.onOpenBranch}
            className="text-[11px]"
          />
        </div>

        <div className="flex items-center gap-1.5">
          <Cloud className="h-3.5 w-3.5 shrink-0 text-[#706E6B]" />
          <select
            value={env.org_id || ''}
            onChange={(e) => onChangeEnvOrg(env.id, e.target.value || null)}
            className="min-w-0 flex-1 rounded border border-[#DDDBDA] bg-[#FAFAFA] px-1.5 py-1 text-[11px] font-medium text-[#181818] focus:border-[#0176D3] focus:outline-none"
          >
            <option value="">-- Select Credential --</option>
            {orgs.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
          {env.org_status && (
            <span
              className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                env.org_status === 'CONNECTED' ? 'bg-[#2E844A]' : 'bg-[#FE9339]'
              }`}
              title={`Org status: ${env.org_status}`}
            />
          )}
        </div>
      </div>
      <Handle type="source" position={Position.Right} className="!h-2.5 !w-2.5 !border-white !bg-[#0176D3]" />
    </div>
  );
}

type ConnEdgeData = {
  conn: PipelineConnection;
  onPromoteClick: (sourceEnvId: string, targetEnvId: string, isBackPromotion: boolean) => void;
};

function ConnectionEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
}: EdgeProps<Edge<ConnEdgeData>>) {
  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  });

  if (!data) return null;
  const { conn, onPromoteClick } = data;

  return (
    <>
      <path
        id={id}
        className="react-flow__edge-path stroke-[#0176D3]/60"
        d={edgePath}
        strokeWidth={2.25}
        fill="none"
      />
      <EdgeLabelRenderer>
        <div
          style={{
            position: 'absolute',
            transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
            pointerEvents: 'all',
          }}
          className="flex flex-col items-center gap-1 rounded-lg border border-[#DDDBDA] bg-white p-1.5 shadow-sm"
        >
          <button
            onClick={() => onPromoteClick(conn.source_env_id, conn.target_env_id, false)}
            className={`flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-semibold transition ${
              conn.aheadCount > 0
                ? 'bg-[#0176D3] text-white hover:bg-[#014486]'
                : 'bg-[#F3F3F3] text-[#444444] hover:bg-[#E5E5E5]'
            }`}
            title="Promote User Stories forward"
          >
            <ArrowUpRight className="h-3 w-3" />
            Promote {conn.aheadCount > 0 ? `(${conn.aheadCount})` : ''}
          </button>

          {conn.behindCount > 0 && (
            <button
              onClick={() => onPromoteClick(conn.target_env_id, conn.source_env_id, true)}
              className="flex items-center gap-1 rounded bg-[#FE9339] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#DD7A01]"
              title="Back-Promote missing stories down to lower environment"
            >
              <ArrowDownLeft className="h-3 w-3" />
              Back-Promote ({conn.behindCount})
            </button>
          )}
        </div>
      </EdgeLabelRenderer>
    </>
  );
}

const nodeTypes = { environment: EnvironmentNode };
const edgeTypes = { pipelineEdge: ConnectionEdge };

export const PipelineGraph: React.FC<PipelineGraphProps> = ({
  pipeline,
  orgs,
  gitRepoUrl,
  gitProvider,
  onPromoteClick,
  onNewStoryClick,
  onChangeEnvOrg,
  onOpenBranch,
}) => {
  const nodes: Node<EnvNodeData>[] = useMemo(
    () =>
      pipeline.environments.map((env) => ({
        id: env.id,
        type: 'environment',
        position: { x: env.pos_x, y: env.pos_y },
        data: { env, orgs, gitRepoUrl, gitProvider, onNewStoryClick, onChangeEnvOrg, onOpenBranch },
      })),
    [pipeline.environments, orgs, gitRepoUrl, gitProvider, onNewStoryClick, onChangeEnvOrg, onOpenBranch],
  );

  const edges: Edge<ConnEdgeData>[] = useMemo(
    () =>
      pipeline.connections.map((conn) => ({
        id: conn.id,
        source: conn.source_env_id,
        target: conn.target_env_id,
        type: 'pipelineEdge',
        data: { conn, onPromoteClick },
      })),
    [pipeline.connections, onPromoteClick],
  );

  return (
    <div className="h-[430px] w-full overflow-hidden rounded-lg border border-[#DDDBDA] bg-[#F8F9FB]">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        fitView
        proOptions={{ hideAttribution: true }}
      >
        <Background color="#DDDBDA" gap={20} />
        <Controls />
      </ReactFlow>
    </div>
  );
};
