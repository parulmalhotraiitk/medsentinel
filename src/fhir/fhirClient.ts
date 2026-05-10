import axios, { AxiosInstance } from 'axios';

export interface SharpContext {
  fhirServerUrl: string;
  fhirAccessToken?: string;
  patientId?: string;
}

export function extractSharpContext(headers: Record<string, string | string[] | undefined>): SharpContext {
  const fhirServerUrl =
    (headers['x-fhir-server-url'] as string) ||
    (headers['X-FHIR-Server-URL'] as string) ||
    'http://hapi.fhir.org/baseR4';

  const fhirAccessToken =
    (headers['x-fhir-access-token'] as string) ||
    (headers['X-FHIR-Access-Token'] as string) ||
    undefined;

  const patientId =
    (headers['x-patient-id'] as string) ||
    (headers['X-Patient-ID'] as string) ||
    undefined;

  return { fhirServerUrl, fhirAccessToken, patientId };
}

export function createFhirClient(context: SharpContext): AxiosInstance {
  const headers: Record<string, string> = {
    'Accept': 'application/fhir+json',
    'Content-Type': 'application/fhir+json',
  };

  if (context.fhirAccessToken) {
    headers['Authorization'] = `Bearer ${context.fhirAccessToken}`;
  }

  return axios.create({
    baseURL: context.fhirServerUrl,
    headers,
    timeout: 15000,
  });
}

export async function fhirGet(client: AxiosInstance, path: string): Promise<any> {
  try {
    const response = await client.get(path);
    return response.data;
  } catch (err: any) {
    const status = err?.response?.status;
    const msg = err?.response?.data?.issue?.[0]?.diagnostics || err.message;
    throw new Error(`FHIR request failed (${status}): ${msg}`);
  }
}

export async function getPatientResource(client: AxiosInstance, patientId: string): Promise<any> {
  return fhirGet(client, `/Patient/${patientId}`);
}

export async function getMedicationRequests(client: AxiosInstance, patientId: string): Promise<any[]> {
  // Try MedicationRequest first (standard FHIR R4)
  const bundle = await fhirGet(client, `/MedicationRequest?patient=${patientId}&status=active&_count=50`);
  const fromRequests = (bundle?.entry ?? []).map((e: any) => e.resource).filter(Boolean);

  if (fromRequests.length > 0) return fromRequests;

  // Fallback: try MedicationStatement (used in some bundles/older records)
  try {
    const stmtBundle = await fhirGet(client, `/MedicationStatement?patient=${patientId}&status=active&_count=50`);
    const fromStatements = (stmtBundle?.entry ?? []).map((e: any) => e.resource).filter(Boolean);
    // Normalise MedicationStatement to look like MedicationRequest for our extractors
    return fromStatements.map((s: any) => ({
      ...s,
      dosageInstruction: s.dosage ?? s.dosageInstruction,
    }));
  } catch {
    return [];
  }
}

export async function getConditions(client: AxiosInstance, patientId: string): Promise<any[]> {
  // Fetch ALL conditions (active + resolved) — our tool handles categorisation
  const bundle = await fhirGet(client, `/Condition?patient=${patientId}&_count=100`);
  if (!bundle?.entry) return [];
  return bundle.entry.map((e: any) => e.resource).filter(Boolean);
}

export async function getAllergyIntolerances(client: AxiosInstance, patientId: string): Promise<any[]> {
  const bundle = await fhirGet(client, `/AllergyIntolerance?patient=${patientId}&_count=50`);
  if (!bundle?.entry) return [];
  return bundle.entry.map((e: any) => e.resource).filter(Boolean);
}

export async function getObservations(client: AxiosInstance, patientId: string, code?: string): Promise<any[]> {
  const query = code
    ? `/Observation?patient=${patientId}&code=${code}&_sort=-date&_count=5`
    : `/Observation?patient=${patientId}&_sort=-date&_count=20`;
  const bundle = await fhirGet(client, query);
  if (!bundle?.entry) return [];
  return bundle.entry.map((e: any) => e.resource).filter(Boolean);
}

export function extractMedicationName(medRequest: any): string {
  // Try medicationCodeableConcept first
  const coding = medRequest?.medicationCodeableConcept?.coding?.[0];
  if (coding?.display) return coding.display;
  if (medRequest?.medicationCodeableConcept?.text) return medRequest.medicationCodeableConcept.text;
  // Try medicationReference display
  if (medRequest?.medicationReference?.display) return medRequest.medicationReference.display;
  return 'Unknown Medication';
}

export function extractDosage(medRequest: any): string {
  const dosage = medRequest?.dosageInstruction?.[0];
  if (!dosage) return 'Dosage not specified';
  const text = dosage.text;
  if (text) return text;
  const doseVal = dosage?.doseAndRate?.[0]?.doseQuantity?.value;
  const doseUnit = dosage?.doseAndRate?.[0]?.doseQuantity?.unit;
  const route = dosage?.route?.coding?.[0]?.display;
  const freq = dosage?.timing?.code?.text || dosage?.timing?.repeat?.frequency;
  const parts = [];
  if (doseVal && doseUnit) parts.push(`${doseVal} ${doseUnit}`);
  if (route) parts.push(route);
  if (freq) parts.push(freq);
  return parts.length ? parts.join(', ') : 'See chart';
}
