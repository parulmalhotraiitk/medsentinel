import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import express, { Request, Response } from "express";
import cors from "cors";
import { z } from "zod";

import { extractSharpContext } from "./fhir/fhirClient.js";
import { getPatientMedicationsTool } from "./tools/getPatientMedications.js";
import { getPatientInfoTool } from "./tools/getPatientInfo.js";
import { getPatientConditionsTool } from "./tools/getPatientConditions.js";
import { analyzeDrugInteractionsTool } from "./tools/analyzeDrugInteractions.js";
import { checkDoseAppropriateness } from "./tools/checkDoseAppropriateness.js";
import { getAllergyConflictsTool } from "./tools/getAllergyConflicts.js";
import { generateSafetyBriefTool } from "./tools/generateSafetyBrief.js";

// Session context: shared between the /messages handler and tool handlers
// via closure. This is the correct pattern for SSE-based MCP servers.
interface SessionContext {
  fhirHeaders: Record<string, string>;
}

// --- MCP Server Factory ---
// Each SSE connection gets its own McpServer + SessionContext.
// The sessionContext is a shared reference — /messages updates it each request,
// and tool handlers read from it. This threads FHIR headers into tools correctly.
function createMedSentinelServer(sessionContext: SessionContext): McpServer {
  const server = new McpServer(
    { name: "MedSentinel-MCP", version: "1.0.0" },
    {
      capabilities: {
        extensions: {
          "ai.promptopinion/fhir-context": {
            scopes: [
              { name: "patient/Patient.rs", required: true },
              { name: "patient/MedicationRequest.rs", required: true },
              { name: "patient/AllergyIntolerance.rs", required: true },
              { name: "patient/Observation.rs", required: false },
              { name: "patient/Condition.rs", required: false }
            ]
          }
        }
      }
    } as any
  );

  // Tool 0: Get Patient Info (demographics)
  server.tool(
    "get_patient_info",
    "Fetches basic patient demographic information from FHIR including full name, date of birth, age, gender, blood group, and location.",
    {
      patient_id: z.string().optional().describe("Patient ID. Overrides X-Patient-ID header if provided."),
      fhir_server_url: z.string().optional().describe("FHIR server base URL override. Example: http://hapi.fhir.org/baseR4")
    },
    async (args: any) => {
      try {
        const context = extractSharpContext(sessionContext.fhirHeaders);
        if (args.fhir_server_url) context.fhirServerUrl = args.fhir_server_url;
        if (!context.fhirServerUrl) throw new Error("FHIR server URL required.");
        const result = await getPatientInfoTool(context, args);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      } catch (error: any) {
        return { isError: true, content: [{ type: "text", text: `Error: ${error.message}` }] };
      }
    }
  );

  // Tool 0b: Get Patient Conditions (medical history)
  server.tool(
    "get_patient_conditions",
    "Retrieves the patient's full medical history from FHIR Condition resources — both active (current diseases) and resolved (past conditions). Use this when asked about diseases, diagnoses, illnesses, or medical history.",
    {
      patient_id: z.string().optional().describe("Patient ID. Overrides X-Patient-ID header if provided."),
      fhir_server_url: z.string().optional().describe("FHIR server base URL override. Example: http://hapi.fhir.org/baseR4"),
      include_resolved: z.boolean().optional().describe("Include resolved/past conditions. Defaults to true.")
    },
    async (args: any) => {
      try {
        const context = extractSharpContext(sessionContext.fhirHeaders);
        if (args.fhir_server_url) context.fhirServerUrl = args.fhir_server_url;
        if (!context.fhirServerUrl) throw new Error("FHIR server URL required.");
        const result = await getPatientConditionsTool(context, args);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      } catch (error: any) {
        return { isError: true, content: [{ type: "text", text: `Error: ${error.message}` }] };
      }
    }
  );

  // Tool 1: Get Patient Medications
  server.tool(
    "get_patient_medications",
    "Fetch active medications for a patient from FHIR. Uses SHARP context headers or explicit overrides.",
    {
      patient_id: z.string().optional().describe("Patient ID. Overrides X-Patient-ID header if provided."),
      fhir_server_url: z.string().optional().describe("FHIR server base URL. Overrides X-FHIR-Server-URL header if provided. Example: http://hapi.fhir.org/baseR4")
    },
    async (args: any) => {
      try {
        const context = extractSharpContext(sessionContext.fhirHeaders);
        if (args.fhir_server_url) context.fhirServerUrl = args.fhir_server_url;
        if (!context.fhirServerUrl) throw new Error("FHIR server URL required. Provide fhir_server_url arg or X-FHIR-Server-URL header.");
        const result = await getPatientMedicationsTool(context, args);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      } catch (error: any) {
        return { isError: true, content: [{ type: "text", text: `Error: ${error.message}` }] };
      }
    }
  );

  // Tool 2: Analyze Drug Interactions
  server.tool(
    "analyze_drug_interactions",
    "Analyzes current medications for dangerous drug-drug interactions using clinical knowledgebase.",
    {
      patient_id: z.string().optional().describe("Patient ID to lookup medications."),
      medications: z.array(z.string()).optional().describe("Override with manual list of medication names."),
      fhir_server_url: z.string().optional().describe("FHIR server base URL override. Example: http://hapi.fhir.org/baseR4")
    },
    async (args: any) => {
      try {
        const context = extractSharpContext(sessionContext.fhirHeaders);
        if (args.fhir_server_url) context.fhirServerUrl = args.fhir_server_url;
        const result = await analyzeDrugInteractionsTool(context, args);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      } catch (error: any) {
        return { isError: true, content: [{ type: "text", text: `Error: ${error.message}` }] };
      }
    }
  );

  // Tool 3: Check Dose Appropriateness
  server.tool(
    "check_dose_appropriateness",
    "Checks if medication doses are appropriate based on patient age and renal function (eGFR).",
    {
      patient_id: z.string().optional().describe("Patient ID."),
      fhir_server_url: z.string().optional().describe("FHIR server base URL override. Example: http://hapi.fhir.org/baseR4")
    },
    async (args: any) => {
      try {
        const context = extractSharpContext(sessionContext.fhirHeaders);
        if (args.fhir_server_url) context.fhirServerUrl = args.fhir_server_url;
        const result = await checkDoseAppropriateness(context, args);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      } catch (error: any) {
        return { isError: true, content: [{ type: "text", text: `Error: ${error.message}` }] };
      }
    }
  );

  // Tool 4: Get Allergy Conflicts
  server.tool(
    "get_allergy_conflicts",
    "Checks active medications against documented FHIR AllergyIntolerance resources, including drug class cross-reactivity.",
    {
      patient_id: z.string().optional().describe("Patient ID."),
      fhir_server_url: z.string().optional().describe("FHIR server base URL override. Example: http://hapi.fhir.org/baseR4")
    },
    async (args: any) => {
      try {
        const context = extractSharpContext(sessionContext.fhirHeaders);
        if (args.fhir_server_url) context.fhirServerUrl = args.fhir_server_url;
        const result = await getAllergyConflictsTool(context, args);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      } catch (error: any) {
        return { isError: true, content: [{ type: "text", text: `Error: ${error.message}` }] };
      }
    }
  );

  // Tool 5: Generate Safety Brief (Master tool — AI-powered via Gemini)
  server.tool(
    "generate_safety_brief",
    "Master tool: orchestrates all medication safety checks in parallel and uses Gemini 3.1 Pro AI to generate a comprehensive clinician-facing safety narrative.",
    {
      patient_id: z.string().optional().describe("Patient ID."),
      fhir_server_url: z.string().optional().describe("FHIR server base URL override. Example: http://hapi.fhir.org/baseR4")
    },
    async (args: any) => {
      try {
        const context = extractSharpContext(sessionContext.fhirHeaders);
        if (args.fhir_server_url) context.fhirServerUrl = args.fhir_server_url;
        const result = await generateSafetyBriefTool(context, args);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      } catch (error: any) {
        return { isError: true, content: [{ type: "text", text: `Error: ${error.message}` }] };
      }
    }
  );

  return server;
}

// --- Session Registry ---
// Maps sessionId -> { transport, sessionContext }
// sessionContext is the shared mutable object that /messages updates before
// each tool call so FHIR headers are always current.
interface SessionEntry {
  transport: SSEServerTransport;
  sessionContext: SessionContext;
}
const activeSessions = new Map<string, SessionEntry>();

// --- Express App ---
const app = express();
app.use(cors());
app.use(express.json()); // Parses body into req.body

// SSE connection endpoint — Prompt Opinion connects here
app.get("/sse", async (req: Request, res: Response) => {
  // Shared context object — updated per-message, read by tool handlers
  const sessionContext: SessionContext = { fhirHeaders: {} };
  const transport = new SSEServerTransport("/messages", res as any);
  const server = createMedSentinelServer(sessionContext);

  // Register BEFORE connecting (prevents race condition with fast clients)
  const sessionId = transport.sessionId;
  activeSessions.set(sessionId, { transport, sessionContext });

  console.log(`[MedSentinel] SSE connected — session: ${sessionId} | active: ${activeSessions.size}`);

  res.on("close", () => {
    activeSessions.delete(sessionId);
    console.log(`[MedSentinel] SSE disconnected — session: ${sessionId} | remaining: ${activeSessions.size}`);
  });

  // Connect after registering
  await server.connect(transport);
});

// Message endpoint — Prompt Opinion POSTs JSON-RPC tool calls here
app.post("/messages", async (req: Request, res: Response) => {
  const sessionId = req.query.sessionId as string;

  if (!sessionId) {
    res.status(400).json({ error: "Missing sessionId query parameter" });
    return;
  }

  const session = activeSessions.get(sessionId);
  if (!session) {
    console.warn(`[MedSentinel] No session for sessionId: ${sessionId}`);
    res.status(404).json({ error: `No active SSE session: ${sessionId}` });
    return;
  }

  // Update FHIR context from the incoming request headers.
  // These are set by Prompt Opinion for every tool call after FHIR scope grant.
  session.sessionContext.fhirHeaders = req.headers as Record<string, string>;

  // KEY FIX: Pass req.body (already parsed JSON-RPC message by express.json())
  // as the parsedBody arg. Previously we were incorrectly passing { requestMeta: ... }
  // which the SDK treated as the message body and rejected with 400.
  await session.transport.handlePostMessage(req as any, res as any, req.body);
});

// Root info page
app.get("/", (_req: Request, res: Response) => {
  res.send(`
    <html>
      <head>
        <title>MedSentinel MCP Server</title>
        <style>
          body { font-family: system-ui, sans-serif; max-width: 800px; margin: 40px auto; line-height: 1.6; padding: 0 20px; background: #0f172a; color: #e2e8f0; }
          h1 { color: #38bdf8; } h3 { color: #7dd3fc; }
          .endpoint { background: #1e293b; padding: 10px; border-radius: 6px; font-family: monospace; color: #4ade80; }
          .badge { background: #14532d; color: #86efac; padding: 2px 10px; border-radius: 999px; font-size: 0.85em; }
          li { margin: 4px 0; }
        </style>
      </head>
      <body>
        <h1>🏥 MedSentinel MCP Server</h1>
        <p>AI-powered medication safety</p>
        <p><strong>Status:</strong> <span class="badge">✅ Live on GCP Cloud Run</span></p>
        <p><strong>Active SSE Sessions:</strong> ${activeSessions.size}</p>
        <h3>Endpoints</h3>
        <ul>
          <li><strong>SSE (for Prompt Opinion):</strong> <span class="endpoint">/sse</span></li>
          <li><strong>Health:</strong> <span class="endpoint">/health</span></li>
        </ul>
        <h3>Tools (7)</h3>
        <ul>
          <li>👤 get_patient_info</li>
          <li>📋 get_patient_conditions</li>
          <li>🔬 get_patient_medications</li>
          <li>⚠️ analyze_drug_interactions</li>
          <li>💊 check_dose_appropriateness</li>
          <li>🚨 get_allergy_conflicts</li>
          <li>🤖 generate_safety_brief (Gemini 3.1 Pro)</li>
        </ul>
      </body>
    </html>
  `);
});

// Health check
app.get("/health", (_req: Request, res: Response) => {
  res.json({
    status: "ok",
    service: "MedSentinel-MCP",
    version: "1.0.0",
    activeSessions: activeSessions.size,
    geminiConfigured: !!process.env.GEMINI_API_KEY
  });
});

// Start server
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`[MedSentinel] Server running on port ${PORT}`);
  console.log(`[MedSentinel] SSE: http://localhost:${PORT}/sse`);
  console.log(`[MedSentinel] Gemini: ${process.env.GEMINI_API_KEY ? 'CONFIGURED ✅' : 'NOT SET ⚠️'}`);
  console.log(`[MedSentinel] FHIR Extension: ai.promptopinion/fhir-context ✅`);
});
