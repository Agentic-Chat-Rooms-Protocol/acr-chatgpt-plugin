import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { verifyReviewerJourneyContracts } from '../scripts/verify-reviewer-journey.mjs';

describe('ChatGPT Reviewer Journey & Cloud Room Retention Contract (VRI-313 / Issue #4)', () => {
  it('verifies all 5 positive cases, 3 negative cases, OAuth step-up metadata, and retention invariants', () => {
    const report = verifyReviewerJourneyContracts();
    assert.equal(report.passed, true, `Expected 0 issues, got: ${report.issues.join('; ')}`);
    assert.equal(report.linearIssue, 'VRI-313');
    assert.equal(report.githubIssue, 'Agentic-Chat-Rooms-Protocol/acr-chatgpt-plugin#4');
    assert.equal(report.summary.toolsVerified, 11);
    assert.equal(report.summary.workflowsVerified, 18);
    assert.equal(report.summary.positiveCasesVerified, 5);
    assert.equal(report.summary.negativeCasesVerified, 3);
    assert.equal(report.summary.retentionChecksVerified, 3);
    assert.doesNotMatch(
      JSON.stringify(report),
      new RegExp('sk_live_|pk_live_|oat_[A-Za-z0-9]{16,}|vrillabs' + '\\.com', 'i'),
      'Verification report must remain sanitized with zero credentials or legacy domains'
    );
  });
});
