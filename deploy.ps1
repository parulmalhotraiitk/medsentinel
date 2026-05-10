# MedSentinel - Safe Deployment Script (uses GCP Secret Manager - NO plaintext keys)
# Run from: c:\Users\Toshu\Desktop\PROJECTS\assemble

# Step 1: Store key in Secret Manager (run ONCE - already done if re-deploying)
# gcloud secrets create GEMINI_API_KEY --replication-policy="automatic"
# echo -n "YOUR_KEY" | gcloud secrets versions add GEMINI_API_KEY --data-file=-

# Step 2: Deploy - secret is injected by GCP, never exposed in CLI or logs
gcloud run deploy medsentinel `
  --source . `
  --project agentsassemble `
  --region us-central1 `
  --allow-unauthenticated `
  --set-secrets GEMINI_API_KEY=GEMINI_API_KEY:latest `
  --memory 512Mi `
  --timeout 120
