async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options?.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  getPipelines: () => request<import('./types').Pipeline[]>('/api/pipelines'),
  createPipeline: (body: unknown) => request<{ id: string }>('/api/pipelines', { method: 'POST', body: JSON.stringify(body) }),
  updateEnvironmentOrg: (envId: string, orgId: string | null) =>
    request<{ updated: boolean }>(`/api/environments/${envId}`, { method: 'PATCH', body: JSON.stringify({ orgId }) }),
  syncPipeline: (id: string) => request<{ jobId: string }>(`/api/pipelines/${id}/sync`, { method: 'POST' }),
  getBranches: (id: string) => request<import('./types').GitBranchInfo[]>(`/api/pipelines/${id}/branches`),
  getBranchTree: (pipelineId: string, branch: string) =>
    request<{
      branch: string;
      files: string[];
      commits: { sha: string; author: string; date: string; message: string }[];
      notFound?: boolean;
    }>(`/api/pipelines/${pipelineId}/branch-tree?branch=${encodeURIComponent(branch)}`),
  getBranchFile: (pipelineId: string, branch: string, filePath: string) =>
    request<{ branch: string; filePath: string; content: string }>(
      `/api/pipelines/${pipelineId}/branch-file?branch=${encodeURIComponent(branch)}&filePath=${encodeURIComponent(filePath)}`,
    ),
  getMainComponents: (pipelineId: string) =>
    request<import('./types').MetadataItem[]>(`/api/pipelines/${pipelineId}/main-components`),
  getOrgs: () => request<import('./types').Org[]>('/api/orgs'),
  createOrg: (body: unknown) => request<{ org: import('./types').Org; verification: { ok: boolean; error?: string } }>('/api/orgs', { method: 'POST', body: JSON.stringify(body) }),
  verifyOrg: (id: string) => request<{ ok: boolean; error?: string }>(`/api/orgs/${id}/verify`, { method: 'POST' }),
  deleteOrg: (id: string) => request<{ deleted: boolean }>(`/api/orgs/${id}`, { method: 'DELETE' }),
  getOAuthConfig: () =>
    request<{
      configured: boolean;
      source: 'env' | 'db' | 'none';
      clientIdMasked: string;
      callbackUrl: string;
    }>('/api/oauth/salesforce/config'),
  saveOAuthConfig: (clientId: string, clientSecret: string) =>
    request<{
      configured: boolean;
      source: 'env' | 'db' | 'none';
      clientIdMasked: string;
      callbackUrl: string;
    }>('/api/oauth/salesforce/config', {
      method: 'POST',
      body: JSON.stringify({ clientId, clientSecret }),
    }),
  startSalesforceOAuth: (body: { name: string; orgType: 'SANDBOX' | 'DEV' | 'PROD'; customLoginUrl?: string }) =>
    request<{ authorizeUrl: string; callbackUrl: string }>('/api/oauth/salesforce/start', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getOrgMetadata: (orgId: string, pipelineId?: string, refresh = false) =>
    request<import('./types').MetadataItem[]>(
      `/api/orgs/${orgId}/metadata?${new URLSearchParams({
        ...(pipelineId ? { pipelineId } : {}),
        ...(refresh ? { refresh: 'true' } : {}),
      }).toString()}`,
    ),
  getOrgMetadataFile: (
    orgId: string,
    type: string,
    fullName: string,
    pipelineId?: string,
    refresh = false,
  ) =>
    request<{
      type: string;
      fullName: string;
      files: { path: string; content: string }[];
    }>(
      `/api/orgs/${orgId}/metadata-file?${new URLSearchParams({
        type,
        fullName,
        ...(pipelineId ? { pipelineId } : {}),
        ...(refresh ? { refresh: 'true' } : {}),
      }).toString()}`,
    ),
  getUserStories: (pipelineId?: string) =>
    request<import('./types').UserStory[]>(`/api/user-stories${pipelineId ? `?pipelineId=${encodeURIComponent(pipelineId)}` : ''}`),
  createUserStory: (body: unknown) =>
    request<import('./types').UserStory>('/api/user-stories', { method: 'POST', body: JSON.stringify(body) }),
  getUserStoryDetail: (id: string) =>
    request<import('./types').UserStoryDetail>(`/api/user-stories/${id}`),
  previewComponentDiff: (storyId: string, component: { type: string; fullName: string }) =>
    request<{ files: { filePath: string; baseContent: string; orgContent: string }[] }>(
      `/api/user-stories/${storyId}/preview-diff`,
      { method: 'POST', body: JSON.stringify(component) },
    ),
  commitUserStory: (id: string, body: unknown) =>
    request<{ jobId: string }>(`/api/user-stories/${id}/commit`, { method: 'POST', body: JSON.stringify(body) }),
  getPromotions: (pipelineId?: string) =>
    request<import('./types').Promotion[]>(`/api/promotions${pipelineId ? `?pipelineId=${encodeURIComponent(pipelineId)}` : ''}`),
  getEligibleStories: (params: { pipelineId: string; sourceEnvId: string; targetEnvId: string; isBackPromotion: boolean }) =>
    request<import('./types').UserStory[]>(
      `/api/promotions/eligible?pipelineId=${params.pipelineId}&sourceEnvId=${params.sourceEnvId}&targetEnvId=${params.targetEnvId}&isBackPromotion=${params.isBackPromotion}`,
    ),
  createPromotion: (body: unknown) =>
    request<{ promotion: import('./types').Promotion; jobId: string | null }>('/api/promotions', { method: 'POST', body: JSON.stringify(body) }),
  getPromotionDetail: (id: string) =>
    request<import('./types').Promotion>(`/api/promotions/${id}`),
  mergePromotion: (id: string) =>
    request<{ jobId: string }>(`/api/promotions/${id}/merge`, { method: 'POST' }),
  resolveConflicts: (id: string, resolutions: { conflictId: string; resolvedContent: string }[]) =>
    request<{ jobId: string }>(`/api/promotions/${id}/resolve-conflicts`, {
      method: 'POST',
      body: JSON.stringify({ resolutions }),
    }),
  validatePromotion: (id: string) =>
    request<{ jobId: string }>(`/api/promotions/${id}/validate`, { method: 'POST' }),
  deployPromotion: (id: string) =>
    request<{ jobId: string }>(`/api/promotions/${id}/deploy`, { method: 'POST' }),
  getJobs: () => request<import('./types').JobRecord[]>('/api/jobs'),
  getJob: (id: string) => request<import('./types').JobRecord>(`/api/jobs/${id}`),
  resetDemo: () => request<{ reset: boolean; pipelineId: string }>('/api/demo/reset', { method: 'POST' }),
};
