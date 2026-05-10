import { GoogleGenerativeAI } from '@google/generative-ai';
import { SharpContext } from '../fhir/fhirClient.js';
import { getPatientMedicationsTool } from './getPatientMedications.js';
import { analyzeDrugInteractionsTool } from './analyzeDrugInteractions.js';
import { checkDoseAppropriateness } from './checkDoseAppropriateness.js';
import { getAllergyConflictsTool } from './getAllergyConflicts.js';

// Initialize Gemini AI
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY || '');

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Uses Gemini to synthesize a structured safety analysis into a
 * natural-language clinical narrative — the key AI layer that transforms
 * rule-based findings into actionable clinician-ready intelligence.
 */
async function generateAINarrative(data: {
  patient: string;
  medications: string[];
  interactions: Array<{ severity: string; drug1: string; drug2: string; effect: string; management: string }>;
  doseWarnings: string[];
  allergyConflicts: string[];
  execSummary: string;
  patientAge?: number;
  egfr?: number;
}): Promise<string> {
  if (!process.env.GEMINI_API_KEY) {
    return 'AI narrative unavailable: GEMINI_API_KEY not configured. Please set this environment variable.';
  }

  try {
    const model = genAI.getGenerativeModel({ model: 'gemini-2.5-flash-lite' });

    const interactionText = data.interactions.length > 0
      ? data.interactions.map(i =>
        `- [${i.severity.toUpperCase()}] ${i.drug1} + ${i.drug2}: ${i.effect}. Recommendation: ${i.management}`
      ).join('\n')
      : 'No clinically significant drug-drug interactions identified.';

    const doseText = data.doseWarnings.length > 0
      ? data.doseWarnings.map(w => `- ${w}`).join('\n')
      : 'No dosing concerns identified based on available age and renal function data.';

    const allergyText = data.allergyConflicts.length > 0
      ? data.allergyConflicts.map(a => `- ${a}`).join('\n')
      : 'No allergy-medication conflicts detected.';

    const patientContext = [
      data.patientAge ? `Patient age: ${data.patientAge} years` : null,
      data.egfr ? `eGFR: ${data.egfr} mL/min/1.73m²` : null,
    ].filter(Boolean).join(', ');

    const prompt = `You are an expert clinical pharmacist AI assistant reviewing a medication safety analysis. 
Your role is to synthesize structured safety findings into a concise, clinician-ready narrative that a physician or pharmacist can act on immediately.

PATIENT: ${data.patient}
${patientContext ? `CLINICAL CONTEXT: ${patientContext}` : ''}

ACTIVE MEDICATIONS (${data.medications.length}):
${data.medications.join(', ')}

DRUG INTERACTION ANALYSIS:
${interactionText}

DOSE APPROPRIATENESS:
${doseText}

ALLERGY CONFLICT CHECK:
${allergyText}

SYSTEM SUMMARY: ${data.execSummary}

Write a professional clinical narrative (150–250 words) that:
1. Opens with the overall safety status (urgent/caution/clear)
2. Synthesizes the most clinically important findings — explain WHY they matter, not just WHAT they are
3. Identifies the highest-priority action item for the care team
4. Closes with monitoring or follow-up recommendations
5. Uses standard clinical language appropriate for a pharmacist note

Important: Do NOT just list the findings. Use your clinical reasoning to connect them into a coherent, actionable narrative. This is what a human clinical pharmacist would write after reviewing a chart.`;

    const result = await model.generateContent(prompt);
    const text = result.response.text();
    return text || 'AI narrative generation returned empty response.';
  } catch (error: any) {
    return `AI narrative generation encountered an error: ${error.message}. Structured findings above remain valid for clinical review.`;
  }
}

export async function generateSafetyBriefTool(
  context: SharpContext,
  args: { patient_id?: string }
): Promise<{
  report_title: string;
  patient: string;
  timestamp: string;
  executive_summary: string;
  ai_narrative: string;
  medications: string[];
  drug_interactions: {
    major: number;
    moderate: number;
    details: string[];
  };
  dose_warnings: string[];
  allergy_conflicts: string[];
  clinical_recommendations: string[];
  patient_age_years?: number;
  egfr?: number;
}> {
  const patientId = (args.patient_id && args.patient_id !== 'current') ? args.patient_id : context.patientId;
  if (!patientId) throw new Error('patient_id is required.');

  // Run safety checks sequentially to avoid HAPI FHIR 429 Too Many Requests errors
  const medsInfo = await getPatientMedicationsTool(context, { patient_id: patientId });
  await sleep(500); // Small delay to avoid rate limits
  const interactionsInfo = await analyzeDrugInteractionsTool(context, { patient_id: patientId });
  await sleep(500);
  const doseInfo = await checkDoseAppropriateness(context, { patient_id: patientId });
  await sleep(500);
  const allergyInfo = await getAllergyConflictsTool(context, { patient_id: patientId });

  const majorCount = interactionsInfo.interactions_found.filter(i => i.severity === 'major').length;
  const doseReviews = doseInfo.dose_assessments.filter(d => d.assessment === 'review_required');
  const criticalAllergies = allergyInfo.conflicts.filter(c => c.criticality === 'high');
  const totalCriticalIssues = majorCount + doseReviews.length + criticalAllergies.length;

  let execSummary = '';
  if (totalCriticalIssues > 0) {
    execSummary = `URGENT REVIEW REQUIRED: ${totalCriticalIssues} critical safety issue(s) identified. Immediate clinical intervention is recommended before advancing care plan.`;
  } else if (
    interactionsInfo.interactions_found.length > 0 ||
    doseInfo.dose_assessments.filter(d => d.assessment === 'caution').length > 0 ||
    allergyInfo.conflicts.length > 0
  ) {
    execSummary = `CAUTION: Several moderate safety flags identified. Routine clinical review and monitoring recommended.`;
  } else {
    execSummary = `CLEAR: No clinically significant medication safety issues, adverse interactions, or dosing concerns identified across the current regimen.`;
  }

  const recommendations: string[] = [];
  if (majorCount > 0) recommendations.push('Resolve major drug-drug interactions urgently — consult pharmacist immediately.');
  if (doseReviews.length > 0) recommendations.push(`Adjust dosing for ${doseReviews.length} medication(s) based on renal/age criteria.`);
  if (criticalAllergies.length > 0) recommendations.push('Hold medications conflicting with known high-criticality allergies immediately.');
  if (recommendations.length === 0) recommendations.push('Continue current medication regimen per standard care. Routine monitoring applies.');

  const medicationList = medsInfo.medications.map(m => `${m.name} (${m.dosage})`);
  const interactionDetails = interactionsInfo.interactions_found.map(
    i => `[${i.severity.toUpperCase()}] ${i.drug1} + ${i.drug2}: ${i.effect}`
  );
  const doseWarnings = doseReviews.map(d => `${d.medication}: ${d.reasoning}`);
  const allergyConflictList = allergyInfo.conflicts.map(
    c => `[${c.criticality.toUpperCase()}] ${c.medication} conflicts with ${c.allergen} allergy.`
  );

  // Generate AI narrative — this is where Gemini synthesizes all findings
  const aiNarrative = await generateAINarrative({
    patient: medsInfo.patient_name,
    medications: medicationList,
    interactions: interactionsInfo.interactions_found,
    doseWarnings,
    allergyConflicts: allergyConflictList,
    execSummary,
    patientAge: doseInfo.patient_age_years,
    egfr: doseInfo.egfr,
  });

  return {
    report_title: 'MedSentinel Comprehensive Medication Safety Brief',
    patient: medsInfo.patient_name,
    timestamp: new Date().toISOString(),
    executive_summary: execSummary,
    ai_narrative: aiNarrative,
    medications: medicationList,
    drug_interactions: {
      major: majorCount,
      moderate: interactionsInfo.interactions_found.filter(i => i.severity === 'moderate').length,
      details: interactionDetails,
    },
    dose_warnings: doseWarnings,
    allergy_conflicts: allergyConflictList,
    clinical_recommendations: recommendations,
    patient_age_years: doseInfo.patient_age_years,
    egfr: doseInfo.egfr,
  };
}
