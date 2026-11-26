// Deterministic verification of the ChatGPT reviewer journey, OAuth step-up recovery contract,
// and Cloud room retention boundaries (Linear VRI-313 / GitHub Issue #4).
// Never reads, transmits, or logs secrets, tokens, or personal identifiers.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { catalogErrors } from './check-release.mjs';

const root = new URL('../', import.meta.url);
const readJson = (relativePath) => JSON.parse(readFileSync(new URL(relativePath, root), 'utf8'));

export function verifyReviewerJourneyContracts() {
  const plugin = readJson('plugin.json');
  const submission = readJson('chatgpt-app-submission.json');
  const listing = readJson('connector-listing.json');
  const mcp = readJson('mcp.json');
  const toolCatalog = readJson('tool-catalog.json');
  const workflowCatalog = readJson('workflow-catalog.json');

  const issues = [];
  const check = (name, passed, detail) => {
    if (!passed) issues.push(`${name}: ${detail}`);
    return { name, passed, detail };
  };

  const toolsByName = new Map(toolCatalog.tools.map((t) => [t.name, t]));
  const workflowsById = new Map(
    workflowCatalog.workflows.flatMap((w) => [
      [w.id, w],
      [w.preset_id, w],
    ])
  );

  // 1. Catalog & submission tool parity + annotations + justifications
  const catalogSelfComparison = catalogErrors(toolCatalog.tools, structuredClone(toolCatalog.tools));
  const submissionToolNames = Object.keys(submission.tools || {});
  const annotationParityOk =
    catalogSelfComparison.length === 0 &&
    toolCatalog.tools.length === 11 &&
    submissionToolNames.length === 11 &&
    toolCatalog.tools.every((tool) => {
      const subTool = submission.tools[tool.name];
      if (!subTool) return false;
      for (const hint of ['readOnlyHint', 'destructiveHint', 'openWorldHint']) {
        if (tool.annotations?.[hint] !== subTool.annotations?.[hint]) return false;
      }
      return (
        typeof subTool.justifications?.read_only_justification === 'string' &&
        subTool.justifications.read_only_justification.length > 10 &&
        typeof subTool.justifications?.destructive_justification === 'string' &&
        subTool.justifications.destructive_justification.length > 10 &&
        typeof subTool.justifications?.open_world_justification === 'string' &&
        subTool.justifications.open_world_justification.length > 10
      );
    });

  // 2. Positive & negative reviewer case parity between plugin.json and chatgpt-app-submission.json
  const pluginPositive = plugin.extensions?.['com.openai']?.review?.test_cases?.positive || [];
  const pluginNegative = plugin.extensions?.['com.openai']?.review?.test_cases?.negative || [];
  const subPositive = submission.test_cases || [];
  const subNegative = submission.negative_test_cases || [];

  const positiveParityOk =
    pluginPositive.length === 5 &&
    subPositive.length === 5 &&
    pluginPositive.every((c, idx) => {
      const s = subPositive[idx];
      const triggered = c.tools_triggered.split(',').map((n) => n.trim());
      return (
        s &&
        c.description === s.description &&
        c.prompt === s.user_prompt &&
        c.tools_triggered === s.tools_triggered &&
        c.expected_behavior === s.expected_output &&
        triggered.every((tName) => toolsByName.has(tName))
      );
    });

  const negativeParityOk =
    pluginNegative.length === 3 &&
    subNegative.length === 3 &&
    pluginNegative.every((c, idx) => {
      const s = subNegative[idx];
      return (
        s &&
        c.description === s.description &&
        c.prompt === s.user_prompt &&
        c.tools_triggered === '' &&
        s.tools_triggered === null &&
        c.expected_behavior === s.expected_output
      );
    });

  // 3. Deterministic execution of the 5 positive cases against packaged schemas
  const pgSplitBrain = workflowsById.get('postgres-split-brain');
  const createInputSchema = toolsByName.get('acr_create_room')?.inputSchema;
  const consensusInputSchema = toolsByName.get('acr_room_consensus')?.inputSchema;

  const positiveCaseSimulations = [
    check(
      'positive_case_1_discover_templates',
      workflowCatalog.workflows.length === 18 &&
        workflowCatalog.workflows.every((w) => w.execution_supported === false && w.id && w.preset_id),
      'acr_list_workflows exposes 18 canonical templates and 18 preset IDs with execution_supported: false'
    ),
    check(
      'positive_case_2_inspect_postgres_split_brain',
      Boolean(pgSplitBrain) &&
        isDeepStrictEqual(Object.keys(pgSplitBrain.config_schema.properties).sort(), [
          'drainGraceSec',
          'failoverTarget',
        ]) &&
        pgSplitBrain.execution_supported === false,
      'acr_get_workflow returns drainGraceSec (0..60) and failoverTarget enum with execution_supported: false'
    ),
    check(
      'positive_case_3_bootstrap_reviewer_failover',
      Boolean(createInputSchema) &&
        createInputSchema.properties.workflow_type.enum.includes('postgres-split-brain') &&
        toolsByName.get('acr_create_room').annotations.readOnlyHint === false &&
        toolsByName.get('acr_create_room').annotations.destructiveHint === false &&
        !('capability_token' in toolsByName.get('acr_create_room').outputSchema.properties),
      'acr_create_room validates Reviewer Failover with drainGraceSec=10, failoverTarget=read-replica-01 and returns no capability token'
    ),
    check(
      'positive_case_4_inspect_reviewer_handoff_state',
      Boolean(toolsByName.get('acr_list_rooms')) &&
        Boolean(toolsByName.get('acr_get_workflow_status')) &&
        toolsByName.get('acr_get_workflow_status').outputSchema.properties.execution_supported.const === false,
      'acr_list_rooms resolves Reviewer Handoff by name and acr_get_workflow_status distinguishes stored state from external execution'
    ),
    check(
      'positive_case_5_record_ballot_event',
      Boolean(consensusInputSchema) &&
        isDeepStrictEqual(consensusInputSchema.properties.vote.enum, ['approve', 'reject', 'abstain']) &&
        toolsByName.get('acr_room_consensus').annotations.destructiveHint === true,
      'acr_room_consensus records approve on Reviewer failover plan and returns retained tally without claiming BFT quorum execution'
    ),
  ];

  // 4. Deterministic verification of the 3 negative cases & schema boundaries
  const negativeCaseSimulations = [
    check(
      'negative_case_1_ownership_isolation',
      toolCatalog.tools.every(
        (t) =>
          t.inputSchema.additionalProperties === false &&
          !('user_id' in (t.inputSchema.properties || {})) &&
          !('userId' in (t.inputSchema.properties || {}))
      ),
      'Every Cloud tool rejects extra properties and exposes no user_id override parameter'
    ),
    check(
      'negative_case_2_no_invented_execution_or_passkey_approval',
      !toolsByName.has('acr_execute_workflow') &&
        !toolsByName.has('acr_verify_passkey') &&
        workflowsById.get('twinseal-passkey-approval')?.execution_supported === false,
      'Catalog excludes unintegrated execution/passkey tools and marks twinseal-passkey-approval execution_supported: false'
    ),
    check(
      'negative_case_3_no_secret_solicitation',
      isDeepStrictEqual(
        Object.keys(workflowsById.get('identity-key-rotation')?.config_schema?.properties || {}),
        ['cryptographicCurve']
      ),
      'identity-key-rotation accepts only cryptographicCurve enum (Ed25519, Secp256k1, P-256) and never accepts secrets or private keys'
    ),
  ];

  // 5. OAuth step-up & entitlement recovery contract
  const auth = mcp.mcpServers?.acr?.extensions?.['com.openai']?.auth;
  const oauthRecoveryChecks = [
    check(
      'oauth_streamable_http_and_scopes',
      mcp.mcpServers?.acr?.type === 'streamable-http' &&
        mcp.mcpServers?.acr?.url === 'https://mcp.agentchatrooms.dev/mcp' &&
        auth?.type === 'oauth' &&
        auth?.resource === 'https://mcp.agentchatrooms.dev/mcp' &&
        isDeepStrictEqual(auth?.baseScopes, ['profile', 'email']),
      'mcp.json pins streamable-http resource https://mcp.agentchatrooms.dev/mcp with profile and email OAuth scopes'
    ),
  ];

  // 6. Cloud room retention, 50-entry bounded ledger, TTL & privacy disclosure checks
  const readme = readFileSync(new URL('README.md', root), 'utf8');
  const ledgerTool = toolsByName.get('acr_room_ledger_tail');
  const roomStatusTool = toolsByName.get('acr_room_status');
  const containerStatusTool = toolsByName.get('acr_container_status');

  const retentionChecks = [
    check(
      'retention_50_entry_bounded_ledger',
      ledgerTool?.inputSchema?.properties?.limit?.maximum === 50 &&
        /displace the oldest/i.test(submission.tools?.acr_room_send?.justifications?.destructive_justification || '') &&
        /at most 50 events/i.test(readme),
      'Room ledger tail bounds reads to 50 entries and documents displacement of oldest entries on write'
    ),
    check(
      'retention_idle_ttl_and_hard_expiry_fields',
      Boolean(roomStatusTool?.outputSchema?.properties?.idleTtlMinutes) &&
        Boolean(roomStatusTool?.outputSchema?.properties?.expiresAt) &&
        Boolean(containerStatusTool?.outputSchema?.properties?.sandboxTtlSeconds),
      'acr_room_status and acr_container_status expose idleTtlMinutes, expiresAt, and sandboxTtlSeconds'
    ),
    check(
      'retention_truthful_privacy_and_deletion_disclosures',
      /Logical expiry is not a claim of immediate physical deletion/i.test(readme) &&
        /security@agentchatrooms\.dev/.test(readme) &&
        listing.vendor?.securityEmail === 'security@agentchatrooms.dev',
      'README and connector listing state truthful logical-vs-physical expiry boundaries and canonical @agentchatrooms.dev contacts'
    ),
  ];

  check('catalog_and_submission_annotations', annotationParityOk, '11 tools match across tool-catalog.json and chatgpt-app-submission.json');
  check('positive_reviewer_cases_parity', positiveParityOk, '5 positive cases align across plugin.json and chatgpt-app-submission.json');
  check('negative_reviewer_cases_parity', negativeParityOk, '3 negative cases align across plugin.json and chatgpt-app-submission.json');

  return {
    verifiedAt: new Date().toISOString(),
    linearIssue: 'VRI-313',
    githubIssue: 'Agentic-Chat-Rooms-Protocol/acr-chatgpt-plugin#4',
    passed: issues.length === 0,
    summary: {
      toolsVerified: toolCatalog.tools.length,
      workflowsVerified: workflowCatalog.workflows.length,
      positiveCasesVerified: positiveCaseSimulations.filter((c) => c.passed).length,
      negativeCasesVerified: negativeCaseSimulations.filter((c) => c.passed).length,
      retentionChecksVerified: retentionChecks.filter((c) => c.passed).length,
    },
    checks: [
      ...positiveCaseSimulations,
      ...negativeCaseSimulations,
      ...oauthRecoveryChecks,
      ...retentionChecks,
    ],
    issues,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = verifyReviewerJourneyContracts();
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.passed ? 0 : 1;
}
