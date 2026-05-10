import axios from "axios";

interface SharpContext {
  fhirServerUrl?: string;
  fhirAccessToken?: string;
  patientId?: string;
}

export async function getPatientConditionsTool(
  context: SharpContext,
  args: { patient_id?: string; fhir_server_url?: string; include_resolved?: boolean }
) {
  const patientId =
    args.patient_id && args.patient_id !== "current"
      ? args.patient_id
      : context.patientId;

  const fhirServerUrl = args.fhir_server_url || context.fhirServerUrl;

  if (!fhirServerUrl) throw new Error("FHIR server URL is required.");
  if (!patientId) throw new Error("Patient ID is required.");

  const headers: Record<string, string> = { Accept: "application/fhir+json" };
  if (context.fhirAccessToken) {
    headers["Authorization"] = `Bearer ${context.fhirAccessToken}`;
  }

  // Fetch all conditions (active + inactive/resolved)
  const url = `${fhirServerUrl}/Condition?patient=${patientId}&_count=50&_sort=-onset-date`;
  const resp = await axios.get(url, { headers });

  const entries = resp.data?.entry ?? [];

  const active: any[] = [];
  const resolved: any[] = [];
  const unknown: any[] = [];

  for (const e of entries) {
    const res = e.resource;
    const status =
      res.clinicalStatus?.coding?.[0]?.code ??
      res.clinicalStatus?.text?.toLowerCase() ??
      "unknown";

    const name =
      res.code?.text ??
      res.code?.coding?.[0]?.display ??
      "Unknown condition";

    const onset = res.onsetDateTime?.substring(0, 10) ?? null;
    const abated = res.abatementDateTime?.substring(0, 10) ?? null;
    const severity =
      res.severity?.text ??
      res.severity?.coding?.[0]?.display ??
      null;

    const record = { name, status, onset, abated, severity };

    if (status === "active" || status === "recurrence" || status === "relapse") {
      active.push(record);
    } else if (status === "inactive" || status === "remission" || status === "resolved") {
      resolved.push(record);
    } else {
      unknown.push(record);
    }
  }

  return {
    patient_id: patientId,
    total_conditions: entries.length,
    active_conditions: active,
    resolved_past_conditions: resolved,
    other_conditions: unknown,
    summary: entries.length === 0
      ? "No conditions found in FHIR record for this patient."
      : `Found ${active.length} active and ${resolved.length} resolved condition(s).`,
  };
}
