import assert from 'node:assert/strict';
import {validateSegments} from './review-units.mjs';
export function validateHumanReview(review,{candidate,reviewer,competence,authors,unit,domains}) {
 assert.equal(review.commit_id,candidate);assert.equal(review.state,'APPROVED');
 assert.equal(review.user?.login,reviewer.login);assert.ok(!authors.includes(reviewer.login));
 assert.ok(reviewer.competences.includes(competence)&&reviewer.qualificationEvidence?.trim());
 assert.ok(review.submitted_at&&review.html_url);const result=JSON.parse(review.body);
 assert.equal(result.verdict,'approved');assert.deepEqual([...result.reviewedDomains].sort(),[...domains].sort());assert.equal(result.unitId,unit.id);
 validateSegments(result,unit.contracts,domains);
 return result;
}
