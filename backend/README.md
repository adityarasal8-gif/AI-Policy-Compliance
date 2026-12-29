# ComplyLens API

Launch from the repository root using the [setup instructions](../README.md). The API verifies signed Firebase ID tokens against the configured audience and issuer. A workspace code selects a database, while the authenticated owner or a verified, invited email grants access. One Uvicorn process owns the in-memory indexes, rate limiter and short-lived extension keys. Scaling beyond one process requires shared state.

Workspace databases and original policy files live under COMPLYLENS_DATA (default backend/data/workspaces). Existing unscoped legacy files remain untouched and are never assigned to a new account automatically. Re-upload reviewed policies to the appropriate workspace. Use protected storage for this directory. Draft scans retain scores, finding metadata, policy identifiers, department, team and timestamps. Raw drafts, filenames, model explanations and rewrites are excluded from saved reports. Preview scans skip history.

## Retrieval and generation

PDF, DOCX, EML, HTML, Markdown and UTF-8 text uploads have a 5 MB file limit. Extracted draft text is capped at 80,000 characters and policy text at 250,000. Image-only PDFs require OCR elsewhere. Explicit numbered clauses are split before paragraph-aware chunking with a 700-character target and up to 90 characters of overlap.

The retrieval index combines sparse TF-IDF vectors with normalized 384-dimensional [MiniLM embeddings](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2) when available. The compact ONNX model runs on CPU. On Render or when EMBEDDING_MODEL_DIR is set, the first load downloads pinned, checksum-verified weights and tokenizer files if absent. No user data is sent for embeddings. To run the neural test locally, set EMBEDDING_MODEL_DIR to an empty writable model cache outside source control before running pytest. GET /health reports the active retrieval mode. GET /me reports the active workspace clause count. Lexical retrieval remains available if model initialization fails.

Rules detect common risks and simple explicit prohibitions. Similarity is supporting context only. Confidence scores are heuristic. The threshold is controlled by workspace settings. Built-in checks can fire even without a matching policy.

External generation defaults off. An operator can enable ENABLE_LLM_ANALYSIS=true with a server-side GROQ_API_KEY and GROQ_MODEL_NAME only after approving data transfer and costs. Eligible manual checks send draft text and up to 12 retrieved clauses to Groq. Previews, drafts above 12,000 characters and detected secrets skip this call. Detection is incomplete and cannot guarantee that sensitive text is filtered. Model responses require exact draft quotes and a supplied reference ID. Failure or malformed output preserves rule findings and marks the check for review. Automated tests simulate provider requests with synthetic text.
