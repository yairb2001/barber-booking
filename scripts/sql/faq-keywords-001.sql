-- Keywords for each question and answer, so only the matching ones go into the agent's prompt (28.11.2026).
ALTER TABLE agent_faqs ADD COLUMN IF NOT EXISTS keywords TEXT;
