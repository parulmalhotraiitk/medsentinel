import axios from "axios";

interface SharpContext {
  fhirServerUrl?: string;
  fhirAccessToken?: string;
  patientId?: string;
}

export async function getPatientInfoTool(
  context: SharpContext,
  args: { patient_id?: string; fhir_server_url?: string }
) {
  const patientId =
    (args.patient_id && args.patient_id !== "current")
      ? args.patient_id
      : context.patientId;

  const fhirServerUrl = args.fhir_server_url || context.fhirServerUrl;

  if (!fhirServerUrl) throw new Error("FHIR server URL is required.");
  if (!patientId) throw new Error("Patient ID is required.");

  const headers: Record<string, string> = { Accept: "application/fhir+json" };
  if (context.fhirAccessToken) {
    headers["Authorization"] = `Bearer ${context.fhirAccessToken}`;
  }

  // Fetch Patient resource
  const patientResp = await axios.get(`${fhirServerUrl}/Patient/${patientId}`, { headers });
  const patient = patientResp.data;

  // --- Name ---
  const nameObj = patient.name?.[0] ?? {};
  const given = (nameObj.given ?? []).join(" ");
  const family = nameObj.family ?? "";
  const fullName = `${given} ${family}`.trim() || "Unknown";

  // --- Age ---
  let age: number | null = null;
  let dateOfBirth: string | null = null;
  if (patient.birthDate) {
    dateOfBirth = patient.birthDate;
    const dob = new Date(patient.birthDate);
    const today = new Date();
    age = today.getFullYear() - dob.getFullYear();
    const m = today.getMonth() - dob.getMonth();
    if (m < 0 || (m === 0 && today.getDate() < dob.getDate())) age--;
  }

  // --- Gender ---
  const gender = patient.gender ?? "unknown";

  // --- Blood Group (LOINC 882-1) ---
  let bloodGroup = "Not on record";
  try {
    const obsResp = await axios.get(
      `${fhirServerUrl}/Observation?patient=${patientId}&code=882-1&_sort=-date&_count=1`,
      { headers }
    );
    const entries = obsResp.data?.entry ?? [];
    if (entries.length > 0) {
      const obs = entries[0].resource;
      bloodGroup =
        obs?.valueCodeableConcept?.text ??
        obs?.valueCodeableConcept?.coding?.[0]?.display ??
        obs?.valueString ??
        "Not on record";
    }
  } catch {
    // Blood group observation is optional — don't fail if absent
  }

  // --- Contact / Address ---
  const address = patient.address?.[0];
  const city = address?.city ?? null;
  const state = address?.state ?? null;
  const location = [city, state].filter(Boolean).join(", ") || "Not on record";

  return {
    patient_id: patientId,
    full_name: fullName,
    date_of_birth: dateOfBirth,
    age_years: age,
    gender: gender.charAt(0).toUpperCase() + gender.slice(1),
    blood_group: bloodGroup,
    location,
    fhir_server: fhirServerUrl,
  };
}
