import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'copadogit-test-'));
process.env.COPADO_DATA_DIR = tmpDir;

import { trySemanticXmlMerge } from '../src/git/xmlMerge.js';
import { getDb } from '../src/db/schema.js';
import { bootstrapSamplePipeline } from '../src/services/demoBootstrap.js';
import {
  executeBuildPromotionBranch,
  executeCommitUserStory,
  executeDeployPromotion,
  executeResolveConflictsAndContinue,
} from '../src/services/promotionService.js';

describe('CopadoGit Engine', () => {
  after(() => {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore Windows file lock cleanup if any
    }
  });

  it('auto-resolves non-overlapping Salesforce Profile XML additions', () => {
    const base = `<?xml version="1.0" encoding="UTF-8"?>
<Profile xmlns="http://soap.sforce.com/2006/04/metadata">
  <classAccesses><apexClass>BaseClass</apexClass><enabled>true</enabled></classAccesses>
</Profile>`;
    const ours = `<?xml version="1.0" encoding="UTF-8"?>
<Profile xmlns="http://soap.sforce.com/2006/04/metadata">
  <classAccesses><apexClass>BaseClass</apexClass><enabled>true</enabled></classAccesses>
  <classAccesses><apexClass>ClassA</apexClass><enabled>true</enabled></classAccesses>
</Profile>`;
    const theirs = `<?xml version="1.0" encoding="UTF-8"?>
<Profile xmlns="http://soap.sforce.com/2006/04/metadata">
  <classAccesses><apexClass>BaseClass</apexClass><enabled>true</enabled></classAccesses>
  <classAccesses><apexClass>ClassB</apexClass><enabled>true</enabled></classAccesses>
</Profile>`;

    const res = trySemanticXmlMerge(
      'force-app/main/default/profiles/Admin.profile-meta.xml',
      base,
      ours,
      theirs,
    );
    assert.equal(res.resolved, true);
    assert.ok(res.content?.includes('ClassA'));
    assert.ok(res.content?.includes('ClassB'));
    assert.ok(res.content?.includes('BaseClass'));
  });

  it('flags conflicting edits to the exact same Profile XML permission', () => {
    const base = `<Profile><classAccesses><apexClass>BaseClass</apexClass><enabled>true</enabled></classAccesses></Profile>`;
    const ours = `<Profile><classAccesses><apexClass>BaseClass</apexClass><enabled>false</enabled></classAccesses></Profile>`;
    const theirs = `<Profile><classAccesses><apexClass>BaseClass</apexClass><enabled>true</enabled></classAccesses><userPermissions><name>ApiEnabled</name><enabled>true</enabled></userPermissions></Profile>`;

    const res = trySemanticXmlMerge('Admin.profile-meta.xml', base, ours, theirs);
    assert.equal(res.resolved, true);

    const conflictingTheirs = `<Profile><classAccesses><apexClass>BaseClass</apexClass><enabled>true</enabled></classAccesses></Profile>`;
    const res2 = trySemanticXmlMerge('Admin.profile-meta.xml', base, ours, `<Profile><classAccesses><apexClass>BaseClass</apexClass><enabled>maybe</enabled></classAccesses></Profile>`);
    assert.equal(res2.resolved, false);
    assert.ok(conflictingTheirs.length > 0);
  });

  it('combines feature branches into a Promotion Branch, auto-merges XML, pauses for code conflict, resolves, builds delta, and deploys', async () => {
    const db = getDb();
    const { pipelineId, created } = await bootstrapSamplePipeline();
    assert.equal(created, true);

    const envs = db
      .prepare(`SELECT * FROM environments WHERE pipeline_id = ?`)
      .all(pipelineId) as { id: string; name: string }[];
    const dev1 = envs.find((e) => e.name === 'Dev 1')!;
    const intEnv = envs.find((e) => e.name === 'INT')!;

    const stories = db
      .prepare(`SELECT * FROM user_stories WHERE pipeline_id = ? ORDER BY story_key ASC`)
      .all(pipelineId) as { id: string; story_key: string }[];
    assert.equal(stories.length, 2);

    const promoId = 'promo_test_01';
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO promotions (id, pipeline_id, promotion_key, name, source_env_id, target_env_id, promotion_branch, is_back_promotion, test_level, status, created_at, updated_at)
       VALUES (?, ?, 'P-0001', 'Test Release', ?, ?, 'promotion/P-0001-int', 0, 'NoTestRun', 'DRAFT', ?, ?)`,
    ).run(promoId, pipelineId, dev1.id, intEnv.id, now, now);

    db.prepare(
      `INSERT INTO promotion_stories (id, promotion_id, user_story_id, merge_order, merge_status) VALUES (?, ?, ?, 1, 'PENDING')`,
    ).run('ps_1', promoId, stories[0].id);
    db.prepare(
      `INSERT INTO promotion_stories (id, promotion_id, user_story_id, merge_order, merge_status) VALUES (?, ?, ?, 2, 'PENDING')`,
    ).run('ps_2', promoId, stories[1].id);

    const logs: string[] = [];
    const ctx = { jobId: 'job_test', log: (m: string) => logs.push(m) };

    const mergeOutcome = await executeBuildPromotionBranch(promoId, ctx);
    assert.equal(mergeOutcome.waitingConflict, true);
    assert.equal(mergeOutcome.status, 'CONFLICT');

    // Only AccountService.cls should conflict (Admin.profile-meta.xml and CustomLabels.labels-meta.xml auto-resolved!)
    const conflicts = db
      .prepare(`SELECT * FROM promotion_conflicts WHERE promotion_id = ?`)
      .all(promoId) as { id: string; file_path: string }[];
    assert.equal(conflicts.length, 1);
    assert.ok(conflicts[0].file_path.endsWith('AccountService.cls'));

    // Resolve AccountService.cls combining both rules
    const resolvedApex = `public with sharing class AccountService {\n    public static String getTier(Account acc) {\n        if (acc.AnnualRevenue != null && acc.AnnualRevenue > 1000000) return 'VIP_Enterprise';\n        if (acc.NumberOfEmployees != null && acc.NumberOfEmployees >= 500) return 'Global_Corp';\n        return String.isBlank(acc.Industry) ? 'Standard' : 'Enterprise';\n    }\n}\n`;

    const resumeOutcome = await executeResolveConflictsAndContinue(
      promoId,
      [{ conflictId: conflicts[0].id, resolvedContent: resolvedApex }],
      ctx,
    );
    assert.equal(resumeOutcome.waitingConflict, false);
    assert.equal(resumeOutcome.status, 'MERGED');

    const promoAfterMerge = db
      .prepare(`SELECT delta_summary_json FROM promotions WHERE id = ?`)
      .get(promoId) as { delta_summary_json: string };
    const delta = JSON.parse(promoAfterMerge.delta_summary_json);
    assert.ok(delta.packageXml.includes('VipBillingHelper'));
    assert.ok(delta.packageXml.includes('PartnerScoringService'));
    assert.ok(delta.packageXml.includes('AccountService'));
    assert.ok(delta.packageXml.includes('Admin'));

    const deployOutcome = await executeDeployPromotion(promoId, false, ctx);
    assert.equal(deployOutcome.success, true);

    const promoFinal = db
      .prepare(`SELECT status FROM promotions WHERE id = ?`)
      .get(promoId) as { status: string };
    assert.equal(promoFinal.status, 'COMPLETED');

    const movedStories = db
      .prepare(`SELECT environment_id, status FROM user_stories WHERE pipeline_id = ?`)
      .all(pipelineId) as { environment_id: string; status: string }[];
    for (const s of movedStories) {
      assert.equal(s.environment_id, intEnv.id);
      assert.equal(s.status, 'PROMOTED');
    }
  });

  it('supports destructive CustomField deletion generating destructiveChangesPost.xml', async () => {
    const db = getDb();
    const pipe = db.prepare(`SELECT id FROM pipelines LIMIT 1`).get() as { id: string };
    const envs = db
      .prepare(`SELECT id, name FROM environments WHERE pipeline_id = ?`)
      .all(pipe.id) as { id: string; name: string }[];
    const dev1 = envs.find((e) => e.name === 'Dev 1')!;
    const uat = envs.find((e) => e.name === 'UAT')!;

    const now = new Date().toISOString();
    const storyId = 'us_destructive_test';
    db.prepare(
      `INSERT INTO user_stories (id, pipeline_id, story_key, title, description, developer, environment_id, feature_branch, status, created_at, updated_at)
       VALUES (?, ?, 'US-DEL-1', 'Delete Asset.Test__c', '', 'Dev', ?, 'feature/US-DEL-1', 'DRAFT', ?, ?)`,
    ).run(storyId, pipe.id, dev1.id, now, now);

    const ctx = { jobId: 'job_del_test', log: () => {} };
    await executeCommitUserStory(
      {
        storyId,
        commitMessage: 'Destructive delete Asset.Test__c',
        destructiveComponents: [{ type: 'CustomField', fullName: 'Asset.Test__c' }],
      },
      ctx,
    );

    const promoId = 'promo_del_test';
    db.prepare(
      `INSERT INTO promotions (id, pipeline_id, promotion_key, name, source_env_id, target_env_id, promotion_branch, is_back_promotion, test_level, status, created_at, updated_at)
       VALUES (?, ?, 'P-DEL-1', 'Delete Test', ?, ?, 'promotion/P-DEL-1-uat', 0, 'NoTestRun', 'DRAFT', ?, ?)`,
    ).run(promoId, pipe.id, dev1.id, uat.id, now, now);
    db.prepare(
      `INSERT INTO promotion_stories (id, promotion_id, user_story_id, merge_order, merge_status) VALUES ('ps_del', ?, ?, 1, 'PENDING')`,
    ).run(promoId, storyId);

    const res = await executeBuildPromotionBranch(promoId, ctx);
    assert.equal(res.status, 'MERGED');

    const promoRow = db
      .prepare(`SELECT delta_summary_json FROM promotions WHERE id = ?`)
      .get(promoId) as { delta_summary_json: string };
    const delta = JSON.parse(promoRow.delta_summary_json);
    assert.ok(delta.destructiveXml.includes('<members>Asset.Test__c</members>'));
    assert.ok(delta.destructiveXml.includes('<name>CustomField</name>'));
  });

  it('extracts exact CustomField metadataType and API name from Metadata API .object deltas', async () => {
    const db = getDb();
    const pipe = db.prepare(`SELECT id FROM pipelines LIMIT 1`).get() as { id: string };
    const envs = db
      .prepare(`SELECT id, name FROM environments WHERE pipeline_id = ?`)
      .all(pipe.id) as { id: string; name: string }[];
    const dev1 = envs.find((e) => e.name === 'Dev 1')!;
    const uat = envs.find((e) => e.name === 'UAT')!;

    const now = new Date().toISOString();
    const storyId = 'us_field_delta_test';
    db.prepare(
      `INSERT INTO user_stories (id, pipeline_id, story_key, title, description, developer, environment_id, feature_branch, status, created_at, updated_at)
       VALUES (?, ?, 'US-FLD-1', 'Add Lead.NumberofLocations__c', '', 'Dev', ?, 'feature/US-FLD-1', 'DRAFT', ?, ?)`,
    ).run(storyId, pipe.id, dev1.id, now, now);

    const ctx = { jobId: 'job_fld_test', log: () => {} };
    await executeCommitUserStory(
      {
        storyId,
        commitMessage: 'Add Lead.NumberofLocations__c',
        fileChanges: [
          {
            filePath: 'force-app/main/default/objects/Lead.object',
            action: 'ADD',
            metadataType: 'CustomField',
            apiName: 'Lead.NumberofLocations__c',
            content: `<?xml version="1.0" encoding="UTF-8"?>\n<CustomObject xmlns="http://soap.sforce.com/2006/04/metadata">\n    <fields>\n        <fullName>NumberofLocations__c</fullName>\n        <label>Number of Locations</label>\n        <type>Number</type>\n        <precision>4</precision>\n        <scale>0</scale>\n    </fields>\n</CustomObject>\n`,
          },
        ],
      },
      ctx,
    );

    const promoId = 'promo_fld_test';
    db.prepare(
      `INSERT INTO promotions (id, pipeline_id, promotion_key, name, source_env_id, target_env_id, promotion_branch, is_back_promotion, test_level, status, created_at, updated_at)
       VALUES (?, ?, 'P-FLD-1', 'Field Delta Test', ?, ?, 'promotion/P-FLD-1-uat', 0, 'NoTestRun', 'DRAFT', ?, ?)`,
    ).run(promoId, pipe.id, dev1.id, uat.id, now, now);
    db.prepare(
      `INSERT INTO promotion_stories (id, promotion_id, user_story_id, merge_order, merge_status) VALUES ('ps_fld', ?, ?, 1, 'PENDING')`,
    ).run(promoId, storyId);

    const res = await executeBuildPromotionBranch(promoId, ctx);
    assert.equal(res.status, 'MERGED');

    const promoRow = db
      .prepare(`SELECT delta_summary_json FROM promotions WHERE id = ?`)
      .get(promoId) as { delta_summary_json: string };
    const delta = JSON.parse(promoRow.delta_summary_json);
    assert.equal(delta.components[0].metadataType, 'CustomField');
    assert.equal(delta.components[0].member, 'Lead.NumberofLocations__c');
    assert.ok(delta.packageXml.includes('<members>Lead.NumberofLocations__c</members>'));
    assert.ok(delta.packageXml.includes('<name>CustomField</name>'));
  });

  it('assembles SFDX per-field files into isolated Metadata API objects/*.object inside delta zip without leaking other fields', async () => {
    const db = getDb();
    const pipe = db.prepare(`SELECT id FROM pipelines LIMIT 1`).get() as { id: string };
    const envs = db
      .prepare(`SELECT id, name FROM environments WHERE pipeline_id = ?`)
      .all(pipe.id) as { id: string; name: string }[];
    const dev1 = envs.find((e) => e.name === 'Dev 1')!;
    const uat = envs.find((e) => e.name === 'UAT')!;

    const now = new Date().toISOString();
    const storyId = 'us_sfdx_field_test';
    db.prepare(
      `INSERT INTO user_stories (id, pipeline_id, story_key, title, description, developer, environment_id, feature_branch, status, created_at, updated_at)
       VALUES (?, ?, 'US-SFDX-1', 'Add Asset.Odapoc_01__c', '', 'Dev', ?, 'feature/US-SFDX-1', 'DRAFT', ?, ?)`,
    ).run(storyId, pipe.id, dev1.id, now, now);

    const ctx = { jobId: 'job_sfdx_test', log: () => {} };
    await executeCommitUserStory(
      {
        storyId,
        commitMessage: 'Add Asset.Odapoc_01__c',
        fileChanges: [
          {
            filePath: 'force-app/main/default/objects/Asset/fields/Odapoc_01__c.field-meta.xml',
            action: 'SELECTIVE_COMMIT',
            metadataType: 'CustomField',
            apiName: 'Asset.Odapoc_01__c',
            content: `<?xml version="1.0" encoding="UTF-8"?>\n<CustomField xmlns="http://soap.sforce.com/2006/04/metadata">\n    <fullName>Odapoc_01__c</fullName>\n    <label>Odapoc 01</label>\n    <length>255</length>\n    <type>Text</type>\n</CustomField>\n`,
          },
        ],
      },
      ctx,
    );

    const promoId = 'promo_sfdx_test';
    db.prepare(
      `INSERT INTO promotions (id, pipeline_id, promotion_key, name, source_env_id, target_env_id, promotion_branch, is_back_promotion, test_level, status, created_at, updated_at)
       VALUES (?, ?, 'P-SFDX-1', 'SFDX Field Test', ?, ?, 'promotion/P-SFDX-1-uat', 0, 'NoTestRun', 'DRAFT', ?, ?)`,
    ).run(promoId, pipe.id, dev1.id, uat.id, now, now);
    db.prepare(
      `INSERT INTO promotion_stories (id, promotion_id, user_story_id, merge_order, merge_status) VALUES ('ps_sfdx', ?, ?, 1, 'PENDING')`,
    ).run(promoId, storyId);

    const res = await executeBuildPromotionBranch(promoId, ctx);
    assert.equal(res.status, 'MERGED');

    const promoRow = db
      .prepare(`SELECT delta_summary_json FROM promotions WHERE id = ?`)
      .get(promoId) as { delta_summary_json: string };
    const delta = JSON.parse(promoRow.delta_summary_json);
    assert.equal(delta.components[0].metadataType, 'CustomField');
    assert.equal(delta.components[0].member, 'Asset.Odapoc_01__c');
    assert.equal(delta.components[0].action, 'SELECTIVE_COMMIT');

    const zip = new AdmZip(delta.zipPath);
    const assetEntry = zip.getEntry('objects/Asset.object');
    assert.ok(assetEntry, 'Expected assembled objects/Asset.object in delta zip');
    const assetXml = assetEntry!.getData().toString('utf8');
    assert.ok(assetXml.includes('<fullName>Odapoc_01__c</fullName>'));
    assert.ok(!assetXml.includes('Test__c'));
  });
});
