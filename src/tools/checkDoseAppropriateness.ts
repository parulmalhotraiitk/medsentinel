import { createFhirClient, getPatientResource, getMedicationRequests, getObservations, extractMedicationName, extractDosage, SharpContext } from '../fhir/fhirClient.js';

interface DoseCheckResult {
  medication: string;
  prescribed_dose: string;
  patient_age_years?: number;
  egfr?: number;
  assessment: 'appropriate' | 'caution' | 'review_required' | 'unable_to_assess';
  reasoning: string;
  recommendation: string;
}

function calculateAge(birthDate: string): number {
  const birth = new Date(birthDate);
  const now = new Date();
  let age = now.getFullYear() - birth.getFullYear();
  const m = now.getMonth() - birth.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < birth.getDate())) age--;
  return age;
}

function parseEgfr(observations: any[]): number | undefined {
  // LOINC codes for eGFR: 98979-8, 62238-1, 33914-3, 50044-7
  const eGFRCodes = ['98979-8', '62238-1', '33914-3', '50044-7', '48642-3'];
  for (const obs of observations) {
    const code = obs?.code?.coding?.[0]?.code;
    if (code && eGFRCodes.includes(code)) {
      return obs?.valueQuantity?.value;
    }
    // Fallback: look for creatinine-based text
    const display = (obs?.code?.coding?.[0]?.display || obs?.code?.text || '').toLowerCase();
    if (display.includes('egfr') || display.includes('glomerular')) {
      return obs?.valueQuantity?.value;
    }
  }
  return undefined;
}

function assessDose(
  medName: string,
  dosageText: string,
  age?: number,
  egfr?: number
): { assessment: DoseCheckResult['assessment']; reasoning: string; recommendation: string } {
  const med = medName.toLowerCase();
  const issues: string[] = [];
  let assessment: DoseCheckResult['assessment'] = 'appropriate';

  // Age-based checks
  if (age !== undefined) {
    if (age >= 65) {
      const highRiskElderly = ['benzodiazepine', 'diazepam', 'alprazolam', 'lorazepam', 'zolpidem', 'diphenhydramine', 'hydroxyzine', 'oxycodone', 'morphine', 'nsaid', 'ibuprofen', 'naproxen'];
      if (highRiskElderly.some(r => med.includes(r))) {
        issues.push(`Beers Criteria: This medication class is considered potentially inappropriate in patients ≥65 years due to increased risk of falls, cognitive impairment, or adverse GI/renal effects.`);
        assessment = 'review_required';
      }
    }
    if (age < 18) {
      issues.push(`Pediatric patient detected (age ${age}). Verify weight-based dosing is appropriate.`);
      if (assessment === 'appropriate') assessment = 'caution';
    }
  }

  // Renal dose adjustment checks
  if (egfr !== undefined) {
    const renalSensitive: Record<string, { threshold: number; note: string }> = {
      metformin: { threshold: 30, note: 'Contraindicated when eGFR < 30 mL/min/1.73m². Risk of lactic acidosis.' },
      digoxin: { threshold: 30, note: 'Reduce dose significantly when eGFR < 30. Risk of toxicity.' },
      gabapentin: { threshold: 60, note: 'Dose reduction required when eGFR < 60 mL/min/1.73m².' },
      pregabalin: { threshold: 60, note: 'Dose reduction required when eGFR < 60 mL/min/1.73m².' },
      lisinopril: { threshold: 10, note: 'Use with extreme caution when eGFR < 10; risk of acute kidney injury.' },
      spironolactone: { threshold: 30, note: 'Contraindicated when eGFR < 30 due to hyperkalemia risk.' },
      allopurinol: { threshold: 30, note: 'Significant dose reduction required when eGFR < 30.' },
      colchicine: { threshold: 30, note: 'Dose reduction and increased monitoring required in renal impairment.' },
    };

    for (const [drug, info] of Object.entries(renalSensitive)) {
      if (med.includes(drug) && egfr < info.threshold) {
        issues.push(`Renal impairment alert (eGFR: ${egfr} mL/min/1.73m²): ${info.note}`);
        assessment = 'review_required';
        break;
      } else if (med.includes(drug) && egfr < info.threshold * 1.5) {
        issues.push(`Mild-moderate renal impairment (eGFR: ${egfr}). Monitor dose of ${drug} per renal dosing guidelines.`);
        if (assessment === 'appropriate') assessment = 'caution';
        break;
      }
    }
  }

  if (issues.length === 0) {
    return {
      assessment: 'appropriate',
      reasoning: `No age or renal dose concerns identified for ${medName}${age ? ` (age ${age})` : ''}${egfr ? `, eGFR ${egfr}` : ''}.`,
      recommendation: 'Continue at current dose per prescriber plan. Routine monitoring applies.',
    };
  }

  const recommendation =
    assessment === 'review_required'
      ? 'Pharmacist and prescriber review strongly recommended before dispensing or continuing.'
      : 'Monitor patient closely. Consider prescriber consultation.';

  return { assessment, reasoning: issues.join(' | '), recommendation };
}

export async function checkDoseAppropriateness(
  context: SharpContext,
  args: { patient_id?: string }
): Promise<{ dose_assessments: DoseCheckResult[]; patient_age_years?: number; egfr?: number; summary: string }> {
  const patientId = (args.patient_id && args.patient_id !== 'current') ? args.patient_id : context.patientId;
  if (!patientId) throw new Error('patient_id is required.');

  const client = createFhirClient(context);

  const [patient, medRequests, observations] = await Promise.all([
    getPatientResource(client, patientId),
    getMedicationRequests(client, patientId),
    getObservations(client, patientId),
  ]);

  const birthDate = patient?.birthDate;
  const age = birthDate ? calculateAge(birthDate) : undefined;
  const egfr = parseEgfr(observations);

  const dose_assessments: DoseCheckResult[] = medRequests.map((mr: any) => {
    const name = extractMedicationName(mr);
    const dosage = extractDosage(mr);
    const { assessment, reasoning, recommendation } = assessDose(name, dosage, age, egfr);
    return {
      medication: name,
      prescribed_dose: dosage,
      patient_age_years: age,
      egfr,
      assessment,
      reasoning,
      recommendation,
    };
  });

  const reviewRequired = dose_assessments.filter(d => d.assessment === 'review_required').length;
  const caution = dose_assessments.filter(d => d.assessment === 'caution').length;

  const summary =
    reviewRequired > 0
      ? `⚠️ ${reviewRequired} medication(s) require urgent dose review${egfr ? ` (eGFR: ${egfr})` : ''}${age ? `, patient age: ${age}` : ''}.`
      : caution > 0
      ? `⚡ ${caution} medication(s) flagged for monitoring${age ? ` (age ${age})` : ''}.`
      : `✅ All ${dose_assessments.length} medication doses appear appropriate for this patient's profile.`;

  return { dose_assessments, patient_age_years: age, egfr, summary };
}
