export interface Org {
  id: string;
  name: string;
  org_id: string | null;
  instance_url: string | null;
  login_url: string;
  username: string | null;
  org_type: 'SANDBOX' | 'DEV' | 'PROD';
  auth_method: 'SFDX_AUTH_URL' | 'CREDENTIALS' | 'OAUTH2' | 'DEMO';
  connection_status: string;
  last_checked_at: string | null;
}

export interface Environment {
  id: string;
  pipeline_id: string;
  name: string;
  org_id: string | null;
  org_name?: string | null;
  org_auth_method?: string | null;
  org_status?: string | null;
  git_branch: string;
  env_type: 'DEV' | 'INT' | 'UAT' | 'PROD';
  pos_x: number;
  pos_y: number;
}

export interface PipelineConnection {
  id: string;
  pipeline_id: string;
  source_env_id: string;
  target_env_id: string;
  require_validation: number;
  test_level: 'NoTestRun' | 'RunLocalTests' | 'RunSpecifiedTests' | 'RunAllTestsInOrg';
  auto_back_promote: number;
  aheadCount: number;
  behindCount: number;
}

export interface Pipeline {
  id: string;
  name: string;
  git_provider: string;
  git_repo_url: string;
  local_repo_path: string;
  main_branch: string;
  source_dir: string;
  environments: Environment[];
  connections: PipelineConnection[];
}

export interface UserStory {
  id: string;
  pipeline_id: string;
  story_key: string;
  title: string;
  description: string;
  developer: string;
  environment_id: string;
  environment_name?: string;
  environment_branch?: string;
  feature_branch: string;
  base_commit_sha: string | null;
  latest_commit_sha: string | null;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface UserStoryMetadataRow {
  id: string;
  user_story_id: string;
  metadata_type: string;
  api_name: string;
  file_path: string;
  action: 'ADD' | 'MODIFY' | 'DELETE' | 'SELECTIVE_COMMIT';
  commit_sha: string | null;
  created_at: string;
}

export interface UserStoryDetail extends UserStory {
  metadata: UserStoryMetadataRow[];
  diffFiles: { status: string; filePath: string }[];
}

export interface DeltaComponent {
  metadataType: string;
  member: string;
  filePath: string;
  action: 'ADD' | 'MODIFY' | 'DELETE' | 'SELECTIVE_COMMIT';
}

export interface DeltaSummary {
  packageXml: string;
  destructiveXml: string | null;
  components: DeltaComponent[];
  totalAddedOrModified: number;
  totalDeleted: number;
}

export interface PromotionConflict {
  id: string;
  promotion_id: string;
  user_story_id: string | null;
  file_path: string;
  base_content: string;
  ours_content: string;
  theirs_content: string;
  resolved_content: string | null;
  status: 'UNRESOLVED' | 'AUTO_RESOLVED' | 'RESOLVED';
}

export interface Promotion {
  id: string;
  pipeline_id: string;
  promotion_key: string;
  name: string;
  source_env_id: string;
  target_env_id: string;
  source_env_name?: string;
  target_env_name?: string;
  source_branch?: string;
  target_branch?: string;
  promotion_branch: string;
  is_back_promotion: number;
  test_level: 'NoTestRun' | 'RunLocalTests' | 'RunSpecifiedTests' | 'RunAllTestsInOrg';
  check_only: number;
  status: string;
  sf_deploy_id: string | null;
  deltaSummary?: DeltaSummary | null;
  stories?: (UserStory & { merge_order: number; merge_status: string })[];
  conflicts?: PromotionConflict[];
  jobs?: JobRecord[];
  created_at: string;
}

export interface JobRecord {
  id: string;
  pipeline_id: string | null;
  promotion_id: string | null;
  user_story_id: string | null;
  job_type: string;
  status: string;
  logs_json?: string;
  logs?: string[];
  result_json?: string | null;
  created_at: string;
}

export interface GitBranchInfo {
  branch: string;
  sha: string;
  date: string;
  subject: string;
}

export interface MetadataItem {
  type: string;
  fullName: string;
  fileName: string;
  lastModifiedByName?: string;
  lastModifiedDate?: string;
}
