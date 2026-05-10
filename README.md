# 🏥 MedSentinel: Clinical Safety MCP Server

MedSentinel is an advanced AI clinical decision-support Model Context Protocol (MCP) server. It connects AI agents to real-time hospital Electronic Health Record (EHR) systems via the global **FHIR R4** standard, enabling them to perform life-saving medication safety analyses.

## 🚀 Why MedSentinel?
Modern LLMs are powerful, but they hallucinate and lack access to real-time patient data. MedSentinel solves this by acting as a secure bridge between an AI Agent (like Gemini) and a hospital's FHIR database. 

With MedSentinel, a doctor can simply ask their AI assistant: *"Run a medication safety check on this patient,"* and the AI will automatically fetch the patient's live chart and cross-reference their active medications against their kidney function, age, and allergies — then generate a clinical narrative powered by **Google Gemini Flash Lite**.

## 🛠️ Included MCP Tools (7)
This server exposes 7 powerful tools to any connected AI Agent:

1. **`get_patient_info`** — Retrieves patient demographics (Name, Age, Blood Group, Location).
2. **`get_patient_conditions`** — Fetches the patient's full medical history (Active & Resolved conditions).
3. **`get_patient_medications`** — Pulls the patient's current active medication list.
4. **`analyze_drug_interactions`** — Cross-checks medications against 20+ severe drug-drug interaction rules.
5. **`check_dose_appropriateness`** — Flags dangerous dosing based on renal function (eGFR) and age (Beers Criteria).
6. **`get_allergy_conflicts`** — Detects dangerous drug-allergy contraindications.
7. **`generate_safety_brief`** — The Master Tool: Runs all safety checks simultaneously and generates a comprehensive clinical pharmacist narrative powered by **Gemini 2.5 Flash Lite** (`gemini-2.5-flash-lite`).

## 🏗️ Architecture
- **Protocol:** Model Context Protocol (MCP) via HTTP/SSE.
- **Data Standard:** HL7 FHIR R4.
- **Backend:** Node.js / TypeScript.
- **AI Model:** Google Gemini 2.5 Flash Lite (`gemini-2.5-flash-lite`) via `@google/generative-ai`.
- **Deployment:** Google Cloud Run (Serverless) · Project: `agentsassemble` · Region: `us-central1`.
- **Default Database:** `http://hapi.fhir.org/baseR4` (HAPI FHIR Public Sandbox).

Because MedSentinel uses the global FHIR standard, this exact codebase can be plugged directly into **Epic, Cerner**, or any modern hospital database without changing a single line of code.

## 💻 How to Run Locally

1. **Install dependencies:**
   ```bash
   npm install
   ```

2. **Build the project:**
   ```bash
   npm run build
   ```

3. **Start the MCP server:**
   ```bash
   npm start
   ```

## 🌐 How to Use in Prompt Opinion
1. Add a new Webhook/SSE MCP Tool in Prompt Opinion.
2. Point it to your deployed Cloud Run URL: `https://medsentinel-636225445481.us-central1.run.app/sse`
3. Paste the MedSentinel system prompt into your Agent's System Prompt field.
4. Use patient ID `132011896` and FHIR server `http://hapi.fhir.org/baseR4` in your queries.

---
*Disclaimer: MedSentinel is a clinical decision-support tool. All medication decisions must be made by a licensed healthcare professional.*
