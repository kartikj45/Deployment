import fs from 'node:fs';
import path from 'node:path';
import { getDataDir, getDb, newId } from '../db/schema.js';
import { createBareSampleRemote, ensureLocalMirrorRepo, runGit, withWorktree } from '../git/gitEngine.js';

export async function bootstrapSamplePipeline(): Promise<{ pipelineId: string; created: boolean }> {
  const db = getDb();
  const existing = db.prepare(`SELECT id FROM pipelines LIMIT 1`).get() as { id: string } | undefined;
  if (existing) {
    return { pipelineId: existing.id, created: false };
  }

  const now = new Date().toISOString();
  const dataDir = getDataDir();
  const bareRepoPath = path.join(dataDir, 'remotes', 'sample-sfdx.git');
  const seedPath = path.join(dataDir, 'tmp-seed-' + Date.now());
  const localMirrorPath = path.join(dataDir, 'repos', 'sample-sfdx');

  await createBareSampleRemote(bareRepoPath, seedPath, 'main', [
    'env/dev1',
    'env/dev2',
    'env/int',
    'env/uat',
  ]);
  fs.rmSync(seedPath, { recursive: true, force: true });

  await ensureLocalMirrorRepo(
    bareRepoPath,
    localMirrorPath,
    'main',
    ['env/dev1', 'env/dev2', 'env/int', 'env/uat'],
  );

  // Create 5 Demo Orgs
  const orgDefs = [
    { id: newId('org'), name: 'Dev 1 Sandbox', orgType: 'SANDBOX', url: 'https://dev1-demo.sandbox.my.salesforce.com' },
    { id: newId('org'), name: 'Dev 2 Sandbox', orgType: 'SANDBOX', url: 'https://dev2-demo.sandbox.my.salesforce.com' },
    { id: newId('org'), name: 'INT Sandbox', orgType: 'SANDBOX', url: 'https://int-demo.sandbox.my.salesforce.com' },
    { id: newId('org'), name: 'UAT Sandbox', orgType: 'SANDBOX', url: 'https://uat-demo.sandbox.my.salesforce.com' },
    { id: newId('org'), name: 'Production Org', orgType: 'PROD', url: 'https://prod-demo.my.salesforce.com' },
  ];

  for (const o of orgDefs) {
    db.prepare(
      `INSERT INTO orgs (id, name, org_id, instance_url, login_url, username, org_type, auth_method, connection_status, last_checked_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'DEMO', 'CONNECTED', ?, ?)`,
    ).run(
      o.id,
      o.name,
      `00D${o.id.slice(-15).toUpperCase()}`,
      o.url,
      o.orgType === 'PROD' ? 'https://login.salesforce.com' : 'https://test.salesforce.com',
      `devops@${o.name.toLowerCase().replace(/\s+/g, '')}.demo`,
      o.orgType,
      now,
      now,
    );
  }

  // Create Pipeline
  const pipelineId = newId('pipe');
  db.prepare(
    `INSERT INTO pipelines (id, name, git_provider, git_repo_url, local_repo_path, main_branch, source_dir, created_at)
     VALUES (?, 'Core Salesforce Release Pipeline', 'LOCAL', ?, ?, 'main', 'force-app/main/default', ?)`,
  ).run(pipelineId, bareRepoPath, localMirrorPath, now);

  // Create Environments positioned for React Flow
  const envs = [
    { id: newId('env'), name: 'Dev 1', orgId: orgDefs[0].id, branch: 'env/dev1', type: 'DEV', x: 40, y: 40 },
    { id: newId('env'), name: 'Dev 2', orgId: orgDefs[1].id, branch: 'env/dev2', type: 'DEV', x: 40, y: 220 },
    { id: newId('env'), name: 'INT', orgId: orgDefs[2].id, branch: 'env/int', type: 'INT', x: 350, y: 130 },
    { id: newId('env'), name: 'UAT', orgId: orgDefs[3].id, branch: 'env/uat', type: 'UAT', x: 650, y: 130 },
    { id: newId('env'), name: 'Production', orgId: orgDefs[4].id, branch: 'main', type: 'PROD', x: 950, y: 130 },
  ];

  for (const e of envs) {
    db.prepare(
      `INSERT INTO environments (id, pipeline_id, name, org_id, git_branch, env_type, pos_x, pos_y, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(e.id, pipelineId, e.name, e.orgId, e.branch, e.type, e.x, e.y, now);
  }

  // Pipeline Connections
  const conns = [
    { src: envs[0].id, dst: envs[2].id, testLevel: 'NoTestRun' },
    { src: envs[1].id, dst: envs[2].id, testLevel: 'NoTestRun' },
    { src: envs[2].id, dst: envs[3].id, testLevel: 'RunLocalTests' },
    { src: envs[3].id, dst: envs[4].id, testLevel: 'RunLocalTests' },
  ];
  for (const c of conns) {
    db.prepare(
      `INSERT INTO pipeline_connections (id, pipeline_id, source_env_id, target_env_id, require_validation, test_level, auto_back_promote, created_at)
       VALUES (?, ?, ?, ?, 1, ?, 0, ?)`,
    ).run(newId('conn'), pipelineId, c.src, c.dst, c.testLevel, now);
  }

  // Seed US-101 on Dev 1 (feature/US-101 branched from main)
  const us101Id = newId('us');
  const us101Branch = 'feature/US-101';
  const wt1 = path.join(dataDir, 'worktrees', 'seed-us101');
  const sha101 = await withWorktree(localMirrorPath, wt1, 'origin/main', us101Branch, async (wt) => {
    fs.writeFileSync(
      path.join(wt, 'force-app/main/default/classes/AccountService.cls'),
      `public with sharing class AccountService {\n    public static String getTier(Account acc) {\n        if (acc.AnnualRevenue != null && acc.AnnualRevenue > 1000000) {\n            return 'VIP_Enterprise';\n        }\n        return String.isBlank(acc.Industry) ? 'Standard' : 'Enterprise';\n    }\n}\n`,
    );
    fs.writeFileSync(
      path.join(wt, 'force-app/main/default/classes/VipBillingHelper.cls'),
      `public with sharing class VipBillingHelper {\n    public static Decimal getDiscount() {\n        return 0.15;\n    }\n}\n`,
    );
    fs.writeFileSync(
      path.join(wt, 'force-app/main/default/classes/VipBillingHelper.cls-meta.xml'),
      `<?xml version="1.0" encoding="UTF-8"?>\n<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata">\n    <apiVersion>62.0</apiVersion>\n    <status>Active</status>\n</ApexClass>\n`,
    );
    fs.writeFileSync(
      path.join(wt, 'force-app/main/default/profiles/Admin.profile-meta.xml'),
      `<?xml version="1.0" encoding="UTF-8"?>\n<Profile xmlns="http://soap.sforce.com/2006/04/metadata">\n    <classAccesses>\n        <apexClass>AccountService</apexClass>\n        <enabled>true</enabled>\n    </classAccesses>\n    <classAccesses>\n        <apexClass>VipBillingHelper</apexClass>\n        <enabled>true</enabled>\n    </classAccesses>\n</Profile>\n`,
    );
    fs.writeFileSync(
      path.join(wt, 'force-app/main/default/labels/CustomLabels.labels-meta.xml'),
      `<?xml version="1.0" encoding="UTF-8"?>\n<CustomLabels xmlns="http://soap.sforce.com/2006/04/metadata">\n    <labels>\n        <fullName>Welcome_Message</fullName>\n        <language>en_US</language>\n        <protected>false</protected>\n        <shortDescription>Welcome Message</shortDescription>\n        <value>Welcome to Salesforce</value>\n    </labels>\n    <labels>\n        <fullName>VIP_Banner</fullName>\n        <language>en_US</language>\n        <protected>false</protected>\n        <shortDescription>VIP Banner</shortDescription>\n        <value>Priority VIP Account</value>\n    </labels>\n</CustomLabels>\n`,
    );
    await runGit(wt, ['add', '-A']);
    await runGit(wt, ['commit', '-m', 'US-101: Add VIP tier logic and billing helper']);
    const sha = (await runGit(wt, ['rev-parse', 'HEAD'])).stdout.trim();
    await runGit(wt, ['push', '-u', 'origin', us101Branch]);
    return sha;
  });

  // Seed US-102 on Dev 2 (feature/US-102 branched from main)
  const us102Id = newId('us');
  const us102Branch = 'feature/US-102';
  const wt2 = path.join(dataDir, 'worktrees', 'seed-us102');
  const sha102 = await withWorktree(localMirrorPath, wt2, 'origin/main', us102Branch, async (wt) => {
    fs.writeFileSync(
      path.join(wt, 'force-app/main/default/classes/AccountService.cls'),
      `public with sharing class AccountService {\n    public static String getTier(Account acc) {\n        if (acc.NumberOfEmployees != null && acc.NumberOfEmployees >= 500) {\n            return 'Global_Corp';\n        }\n        return String.isBlank(acc.Industry) ? 'Standard' : 'Enterprise';\n    }\n}\n`,
    );
    fs.writeFileSync(
      path.join(wt, 'force-app/main/default/classes/PartnerScoringService.cls'),
      `public with sharing class PartnerScoringService {\n    public static Integer score(Account acc) {\n        return acc.NumberOfEmployees == null ? 10 : 90;\n    }\n}\n`,
    );
    fs.writeFileSync(
      path.join(wt, 'force-app/main/default/classes/PartnerScoringService.cls-meta.xml'),
      `<?xml version="1.0" encoding="UTF-8"?>\n<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata">\n    <apiVersion>62.0</apiVersion>\n    <status>Active</status>\n</ApexClass>\n`,
    );
    fs.writeFileSync(
      path.join(wt, 'force-app/main/default/profiles/Admin.profile-meta.xml'),
      `<?xml version="1.0" encoding="UTF-8"?>\n<Profile xmlns="http://soap.sforce.com/2006/04/metadata">\n    <classAccesses>\n        <apexClass>AccountService</apexClass>\n        <enabled>true</enabled>\n    </classAccesses>\n    <classAccesses>\n        <apexClass>PartnerScoringService</apexClass>\n        <enabled>true</enabled>\n    </classAccesses>\n</Profile>\n`,
    );
    fs.writeFileSync(
      path.join(wt, 'force-app/main/default/labels/CustomLabels.labels-meta.xml'),
      `<?xml version="1.0" encoding="UTF-8"?>\n<CustomLabels xmlns="http://soap.sforce.com/2006/04/metadata">\n    <labels>\n        <fullName>Welcome_Message</fullName>\n        <language>en_US</language>\n        <protected>false</protected>\n        <shortDescription>Welcome Message</shortDescription>\n        <value>Welcome to Salesforce</value>\n    </labels>\n    <labels>\n        <fullName>Partner_Badge</fullName>\n        <language>en_US</language>\n        <protected>false</protected>\n        <shortDescription>Partner Badge</shortDescription>\n        <value>Certified Partner</value>\n    </labels>\n</CustomLabels>\n`,
    );
    await runGit(wt, ['add', '-A']);
    await runGit(wt, ['commit', '-m', 'US-102: Add Global Corp employee threshold & Partner scoring']);
    const sha = (await runGit(wt, ['rev-parse', 'HEAD'])).stdout.trim();
    await runGit(wt, ['push', '-u', 'origin', us102Branch]);
    return sha;
  });

  const mainSha = (await runGit(localMirrorPath, ['rev-parse', 'origin/main'])).stdout.trim();

  db.prepare(
    `INSERT INTO user_stories (id, pipeline_id, story_key, title, description, developer, environment_id, feature_branch, base_commit_sha, latest_commit_sha, status, created_at, updated_at)
     VALUES (?, ?, 'US-101', 'VIP Revenue Tiering & Billing Helper', 'Adds AnnualRevenue VIP check in AccountService, VipBillingHelper class, Profile access, and VIP_Banner label.', 'Alice', ?, ?, ?, ?, 'READY', ?, ?)`,
  ).run(us101Id, pipelineId, envs[0].id, us101Branch, mainSha, sha101, now, now);

  db.prepare(
    `INSERT INTO user_stories (id, pipeline_id, story_key, title, description, developer, environment_id, feature_branch, base_commit_sha, latest_commit_sha, status, created_at, updated_at)
     VALUES (?, ?, 'US-102', 'Global Corp Employee Tier & Partner Scoring', 'Adds NumberOfEmployees tier check in AccountService, PartnerScoringService, Profile access, and Partner_Badge label.', 'Bob', ?, ?, ?, ?, 'READY', ?, ?)`,
  ).run(us102Id, pipelineId, envs[1].id, us102Branch, mainSha, sha102, now, now);

  return { pipelineId, created: true };
}
