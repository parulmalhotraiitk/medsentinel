import { createFhirClient, extractMedicationName, extractDosage, getMedicationRequests, getPatientResource, SharpContext } from '../fhir/fhirClient.js';

export interface SimpleMedication {
  id: string;
  name: string;
  dosage: string;
  status: string;
  authoredOn?: string;
  prescriber?: string;
  indication?: string;
}

export async function getPatientMedicationsTool(
  context: SharpContext,
  args: { patient_id?: string }
): Promise<{ medications: SimpleMedication[]; patient_name: string; total_count: number; note: string }> {
  const patientId = (args.patient_id && args.patient_id !== 'current') ? args.patient_id : context.patientId;
  if (!patientId) {
    throw new Error('patient_id is required. Provide it as a tool argument or via the X-Patient-ID header.');
  }

  const client = createFhirClient(context);

  const [patient, medRequests] = await Promise.all([
    getPatientResource(client, patientId),
    getMedicationRequests(client, patientId),
  ]);

  const name =
    patient?.name?.[0]
      ? `${patient.name[0].given?.join(' ') || ''} ${patient.name[0].family || ''}`.trim()
      : 'Unknown Patient';

  const medications: SimpleMedication[] = medRequests.map((mr: any) => ({
    id: mr.id || '',
    name: extractMedicationName(mr),
    dosage: extractDosage(mr),
    status: mr.status || 'unknown',
    authoredOn: mr.authoredOn,
    prescriber: mr.requester?.display,
    indication: mr.reasonCode?.[0]?.text || mr.reasonCode?.[0]?.coding?.[0]?.display,
  }));

  return {
    patient_name: name,
    total_count: medications.length,
    medications,
    note: `Retrieved ${medications.length} active medication(s) from FHIR server for patient ${patientId}.`,
  };
}
