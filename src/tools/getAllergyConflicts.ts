import { createFhirClient, getAllergyIntolerances, getMedicationRequests, extractMedicationName, SharpContext } from '../fhir/fhirClient.js';

interface AllergyConflict {
  medication: string;
  allergen: string;
  reaction_type: string;
  criticality: string;
  clinical_status: string;
  conflict_reason: string;
  action_required: string;
}

function normalizeName(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, '');
}

// Drug class cross-reactivity map for allergy checking
const crossReactivityMap: Record<string, string[]> = {
  penicillin: ['amoxicillin', 'ampicillin', 'piperacillin', 'oxacillin', 'nafcillin', 'dicloxacillin'],
  cephalosporin: ['cephalexin', 'cefazolin', 'ceftriaxone', 'cefdinir', 'cefuroxime'],
  sulfa: ['sulfamethoxazole', 'trimethoprim-sulfamethoxazole', 'sulfasalazine', 'furosemide', 'thiazide', 'hydrochlorothiazide'],
  nsaid: ['ibuprofen', 'naproxen', 'diclofenac', 'indomethacin', 'celecoxib', 'aspirin', 'ketorolac'],
  opioid: ['morphine', 'codeine', 'oxycodone', 'hydrocodone', 'fentanyl', 'tramadol'],
};

function checkAllergyConflict(
  medicationName: string,
  allergySubstance: string,
  reactionType: string,
  criticality: string,
  clinicalStatus: string
): AllergyConflict | null {
  const medNorm = normalizeName(medicationName);
  const allergyNorm = normalizeName(allergySubstance);

  // Direct match
  if (medNorm.includes(allergyNorm) || allergyNorm.includes(medNorm)) {
    return {
      medication: medicationName,
      allergen: allergySubstance,
      reaction_type: reactionType || 'Unknown reaction',
      criticality,
      clinical_status: clinicalStatus,
      conflict_reason: `Direct allergy match: patient has documented allergy to "${allergySubstance}" and is currently prescribed "${medicationName}".`,
      action_required: criticality === 'high' ? 'STOP medication immediately. Notify prescriber urgently. Document allergy in chart.' : 'Review with prescriber. Confirm allergy history and consider alternative.',
    };
  }

  // Cross-reactivity check
  for (const [allergyClass, members] of Object.entries(crossReactivityMap)) {
    const allergyBelongsToClass = members.some(m => allergyNorm.includes(normalizeName(m))) || allergyNorm.includes(allergyClass);
    const medBelongsToClass = members.some(m => medNorm.includes(normalizeName(m)));

    if (allergyBelongsToClass && medBelongsToClass && allergyNorm !== medNorm) {
      return {
        medication: medicationName,
        allergen: allergySubstance,
        reaction_type: reactionType || 'Unknown reaction',
        criticality,
        clinical_status: clinicalStatus,
        conflict_reason: `Cross-reactivity risk: patient is allergic to "${allergySubstance}" (${allergyClass} class) and is prescribed "${medicationName}" from the same drug class. Cross-sensitivity may occur.`,
        action_required: 'Verify allergy documentation and confirm with prescriber. Assess cross-reactivity risk before dispensing.',
      };
    }
  }

  return null;
}

export async function getAllergyConflictsTool(
  context: SharpContext,
  args: { patient_id?: string }
): Promise<{
  conflicts: AllergyConflict[];
  allergies_reviewed: number;
  medications_reviewed: number;
  safety_status: string;
}> {
  const patientId = (args.patient_id && args.patient_id !== 'current') ? args.patient_id : context.patientId;
  if (!patientId) throw new Error('patient_id is required.');

  const client = createFhirClient(context);

  const [allergies, medRequests] = await Promise.all([
    getAllergyIntolerances(client, patientId),
    getMedicationRequests(client, patientId),
  ]);

  const conflicts: AllergyConflict[] = [];

  for (const allergy of allergies) {
    const allergySubstance =
      allergy?.code?.coding?.[0]?.display ||
      allergy?.code?.text ||
      allergy?.substance?.coding?.[0]?.display ||
      'Unknown allergen';

    const reactionType = allergy?.reaction?.[0]?.manifestation?.[0]?.coding?.[0]?.display || allergy?.reaction?.[0]?.description || '';
    const criticality = allergy?.criticality || 'unknown';
    const clinicalStatus = allergy?.clinicalStatus?.coding?.[0]?.code || 'active';

    if (clinicalStatus !== 'active' && clinicalStatus !== 'resolved') continue; // Only check active allergies

    for (const med of medRequests) {
      const medName = extractMedicationName(med);
      const conflict = checkAllergyConflict(medName, allergySubstance, reactionType, criticality, clinicalStatus);
      if (conflict) conflicts.push(conflict);
    }
  }

  const highCriticality = conflicts.filter(c => c.criticality === 'high').length;
  const safety_status =
    highCriticality > 0
      ? `🚨 CRITICAL: ${highCriticality} high-criticality allergy-medication conflict(s) detected!`
      : conflicts.length > 0
      ? `⚠️ ${conflicts.length} allergy-medication conflict(s) detected requiring review.`
      : `✅ No allergy-medication conflicts detected across ${medRequests.length} medications and ${allergies.length} documented allergies.`;

  return {
    conflicts,
    allergies_reviewed: allergies.length,
    medications_reviewed: medRequests.length,
    safety_status,
  };
}
