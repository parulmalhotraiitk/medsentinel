import { createFhirClient, getMedicationRequests, getConditions, extractMedicationName, SharpContext } from '../fhir/fhirClient.js';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const interactionRules = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/interactionRules.json'), 'utf-8'));

interface InteractionResult {
  drug1: string;
  drug2: string;
  severity: 'major' | 'moderate' | 'minor';
  mechanism: string;
  effect: string;
  management: string;
  evidence: string;
}

function normalizeName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function resolveToClass(drugName: string): string[] {
  const normalized = normalizeName(drugName);
  const classes: string[] = [normalized];
  for (const [className, members] of Object.entries(interactionRules.drugClasses)) {
    if ((members as string[]).some(m => normalized.includes(normalizeName(m)) || normalizeName(m).includes(normalized))) {
      classes.push(className);
    }
  }
  return classes;
}

function checkPair(drugA: string, drugB: string): InteractionResult | null {
  const namesA = resolveToClass(drugA);
  const namesB = resolveToClass(drugB);

  for (const pair of interactionRules.interactionPairs) {
    const p1 = normalizeName(pair.drug1);
    const p2 = normalizeName(pair.drug2);

    const matchA = namesA.some(n => n.includes(p1) || p1.includes(n));
    const matchB = namesB.some(n => n.includes(p2) || p2.includes(n));
    const matchBA = namesB.some(n => n.includes(p1) || p1.includes(n));
    const matchAB = namesA.some(n => n.includes(p2) || p2.includes(n));

    if ((matchA && matchB) || (matchBA && matchAB)) {
      return {
        drug1: drugA,
        drug2: drugB,
        severity: pair.severity as 'major' | 'moderate' | 'minor',
        mechanism: pair.mechanism,
        effect: pair.effect,
        management: pair.management,
        evidence: pair.evidence,
      };
    }
  }
  return null;
}

export async function analyzeDrugInteractionsTool(
  context: SharpContext,
  args: { patient_id?: string; medications?: string[] }
): Promise<{
  interactions_found: InteractionResult[];
  medications_analyzed: string[];
  risk_summary: string;
  recommendation: string;
}> {
  let medicationNames: string[] = args.medications || [];

  if (medicationNames.length === 0) {
    const patientId = (args.patient_id && args.patient_id !== 'current') ? args.patient_id : context.patientId;
    if (!patientId) throw new Error('Provide patient_id or medications list.');
    const client = createFhirClient(context);
    const [medRequests, conditions] = await Promise.all([
      getMedicationRequests(client, patientId),
      getConditions(client, patientId),
    ]);
    medicationNames = medRequests.map((mr: any) => extractMedicationName(mr));
  }

  const interactions: InteractionResult[] = [];
  for (let i = 0; i < medicationNames.length; i++) {
    for (let j = i + 1; j < medicationNames.length; j++) {
      const result = checkPair(medicationNames[i], medicationNames[j]);
      if (result) interactions.push(result);
    }
  }

  const majorCount = interactions.filter(i => i.severity === 'major').length;
  const moderateCount = interactions.filter(i => i.severity === 'moderate').length;

  let risk_summary = '';
  if (majorCount > 0) {
    risk_summary = `⚠️ HIGH RISK: ${majorCount} major interaction(s) detected requiring immediate clinical attention.`;
  } else if (moderateCount > 0) {
    risk_summary = `⚡ MODERATE RISK: ${moderateCount} moderate interaction(s) detected requiring monitoring.`;
  } else {
    risk_summary = `✅ No clinically significant drug-drug interactions detected among the ${medicationNames.length} analyzed medications.`;
  }

  const recommendation =
    majorCount > 0
      ? 'Immediate pharmacist and physician review recommended before continuing current regimen.'
      : moderateCount > 0
      ? 'Clinical monitoring recommended. Consider pharmacist consultation.'
      : 'Continue current regimen with routine monitoring per standard of care.';

  return {
    interactions_found: interactions,
    medications_analyzed: medicationNames,
    risk_summary,
    recommendation,
  };
}
